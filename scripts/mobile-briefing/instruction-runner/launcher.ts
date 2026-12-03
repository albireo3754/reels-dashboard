// Launcher contract and the Paseo implementation.
import { AGENT_ID, PASEO_BIN } from "./shared";
import { execText, type Exec } from "./exec";

export interface LaunchSpec {
  title: string;
  provider: string;
  model: string;
  mode: string;
  cwd: string;
  newWorkspace?: "worktree";
  labels: Record<string, string>;
  /** Fixed preamble with file paths only; never the instruction text. */
  prompt: string;
}
export interface AgentInfo {
  status: string;
  pendingPermissions: number;
  archived?: boolean;
}

/** The agent's turn is over: nothing pending and idle, closed, errored or archived.
 * Until then (or while inspect fails) its instruction keeps a slot. */
export const agentEnded = (info: AgentInfo) =>
  info.pendingPermissions === 0 &&
  (info.archived === true || ["idle", "closed", "error"].includes(info.status));
export interface Launcher {
  ready(): Promise<boolean>;
  launch(spec: LaunchSpec): Promise<{ agentId: string }>;
  inspect(agentId: string): Promise<AgentInfo>;
  findByLabel(key: string, value: string): Promise<string[]>;
  send(agentId: string, promptFile: string): Promise<void>;
  stop(agentId: string): Promise<void>;
}

const READY_TTL_MS = 5 * 60_000;

export class PaseoLauncher implements Launcher {
  constructor(
    private readonly exec: Exec = execText,
    private readonly bin = PASEO_BIN,
    private readonly now: () => number = Date.now,
  ) {}
  /** `paseo status` makes the daemon re-probe every provider (agy models etc.),
   * so a healthy answer is reused for READY_TTL_MS; failures are never cached. */
  private readyUntil = 0;
  private async json(args: string[], timeoutMs = 20000): Promise<unknown> {
    const { stdout } = await this.exec(this.bin, args, { timeoutMs });
    return JSON.parse(stdout);
  }
  async ready() {
    if (this.now() < this.readyUntil) return true;
    try {
      const s = (await this.json(["status", "--json"], 10000)) as Record<
        string,
        unknown
      >;
      const up =
        s?.localDaemon === "running" && s?.connectedDaemon === "reachable";
      this.readyUntil = up ? this.now() + READY_TTL_MS : 0;
      return up;
    } catch {
      this.readyUntil = 0;
      return false;
    }
  }
  async launch(spec: LaunchSpec) {
    const args = [
      "run",
      "--no-wait",
      "--json",
      "--title",
      spec.title,
      "--provider",
      spec.provider,
      "--model",
      spec.model,
      "--mode",
      spec.mode,
      "--cwd",
      spec.cwd,
    ];
    if (spec.newWorkspace) args.push("--new-workspace", spec.newWorkspace);
    for (const [k, v] of Object.entries(spec.labels))
      args.push("--label", k + "=" + v);
    args.push(spec.prompt);
    const out = (await this.json(args, 120000)) as Record<string, unknown>;
    const agentId = out?.agentId;
    if (typeof agentId !== "string" || !AGENT_ID.test(agentId))
      throw new Error("LAUNCH_NO_ID");
    return { agentId };
  }
  async inspect(agentId: string) {
    const a = (await this.json(["inspect", agentId, "--json"])) as Record<
      string,
      unknown
    >;
    if (!a || typeof a.Status !== "string") throw new Error("INSPECT_INVALID");
    return {
      status: a.Status,
      pendingPermissions: Array.isArray(a.PendingPermissions)
        ? a.PendingPermissions.length
        : 0,
      archived: a.Archived === true,
    };
  }
  async findByLabel(key: string, value: string) {
    const list = await this.json([
      "ls",
      "-a",
      "-g",
      "--label",
      key + "=" + value,
      "--json",
    ]);
    if (!Array.isArray(list)) throw new Error("LS_INVALID");
    return list
      .map((a) =>
        a && typeof a === "object" ? (a as Record<string, unknown>).id : null,
      )
      .filter(
        (id): id is string => typeof id === "string" && AGENT_ID.test(id),
      );
  }
  async send(agentId: string, promptFile: string) {
    await this.exec(
      this.bin,
      ["send", agentId, "--prompt-file", promptFile, "--no-wait", "--json"],
      {
        timeoutMs: 30000,
      },
    );
  }
  async stop(agentId: string) {
    await this.exec(this.bin, ["stop", agentId, "--json"], {
      timeoutMs: 30000,
    });
  }
}
