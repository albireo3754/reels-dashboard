import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import type { Project } from "../../domain/content/project";
import type { RunOutput } from "../../domain/autopilot/autopilot";
import { errorMessage } from "../../shared/lib/errors";
import { AutopilotStore, processAlive, processStartTime } from "../../backend/autopilot/autopilot-store";
import { defaultSecurityRunner, type FetchLike, type SecurityRunner } from "../../backend/planning/linear-source";
import { PlanningStore } from "../../backend/planning/planning-store";
import { LocalStore } from "../../backend/storage/local-store";
import type { Planning } from "../../domain/planning/planning";
import { CliError, type ErrorDetails } from "./outcome";

export interface AutopilotContext {
  /** The profile folder that holds dashboard.json, planning.json and autopilot/. */
  root: string;
  env: NodeJS.ProcessEnv;
  /** The reels bundle this process runs; the executor is started from it. */
  script?: string;
  /** True when stdin and stdout are a terminal. `connect-linear` runs only then. */
  interactive?: boolean;
}
export interface ModelRun { command: string; args: string[]; input: string; cwd: string; timeoutMs: number; env: NodeJS.ProcessEnv; }
/** Everything that touches the clock, processes or the model, so tests can replace it. */
export interface AutopilotDeps {
  now(): Date;
  isAlive(pid: number): boolean;
  /** Start time of a pid, recorded with the reservation so a reused pid is not taken for the executor. */
  processStart(pid: number): string | undefined;
  newId(): string;
  /** Starts the detached executor for one run and returns its pid. `token` is what the executor must present. */
  launch(run: { runId: string; logPath: string; token: string }): Promise<{ pid: number }>;
  /** The only place a model is called. */
  runModel(run: ModelRun): Promise<RunOutput>;
  /**
   * Optional hook a tick runs before it reads the Linear copy (a cheap, model-free refresh of the
   * planning snapshot). A failure ends the tick with zero automatic runs and its reason in `lastTick`.
   */
  refreshPlanning?(input: { now: Date; staleAfterMinutes: number }): Promise<PlanningRefresh>;
  /**
   * The Linear API key store (macOS Keychain through `security`) and `fetch`. When present, a tick refreshes
   * the Linear copy itself before its gate (see {@link linearRefreshHook}). Tests replace both; nothing else
   * in this module reads the Keychain or the network.
   */
  linear?: { runner: SecurityRunner; fetch: FetchLike };
}
/** `checked`: this call read Linear and it answered; a young copy is not read and leaves it false. */
export type PlanningRefresh = { ok: true; refreshed: boolean; checked?: boolean; summary?: Record<string, unknown> } | { ok: false; reason: string; detail?: string };
export type CommandScope = { readOnly?: boolean; inFlight?: ErrorDetails };
export type CommandResult = { data: unknown };

export const automatedEnv = "REELS_AUTOPILOT_AUTOMATED";
/** The executor proves it is the one a tick or manual run started with this value; it is an id, not a credential. */
export const runTokenEnv = "REELS_AUTOPILOT_RUN_TOKEN";
export const lockWaitMs = 30_000;

export function defaultDeps(ctx: AutopilotContext): AutopilotDeps {
  return {
    now: () => new Date(),
    linear: { runner: defaultSecurityRunner, fetch: fetch as FetchLike },
    isAlive: processAlive,
    processStart: processStartTime,
    newId: randomUUID,
    async launch({ runId, logPath, token }) {
      if (!ctx.script) throw new Error("The CLI bundle path is unknown, so the executor cannot start.");
      const log = openSync(logPath, "a", 0o600);
      try {
        const child = spawn(process.execPath, [ctx.script, "autopilot", "execute", "--run", runId], {
          detached: true, stdio: ["ignore", log, log], env: { ...ctx.env, [automatedEnv]: "1", [runTokenEnv]: token },
        });
        await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
        child.unref();
        if (!child.pid) throw new Error("The executor has no pid.");
        return { pid: child.pid };
      } finally { closeSync(log); }
    },
    runModel: ({ command, args, input, cwd, timeoutMs, env }) => new Promise<RunOutput>(resolve => {
      const limit = 5 * 1024 * 1024;
      let stdout = "", stderr = "", timedOut = false, settled = false;
      const finish = (output: RunOutput) => { if (!settled) { settled = true; clearTimeout(timer); resolve(output); } };
      const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, timeoutMs);
      child.stdout.on("data", chunk => { if (stdout.length < limit) stdout += chunk; });
      child.stderr.on("data", chunk => { if (stderr.length < limit) stderr += chunk; });
      child.once("error", error => finish({ code: null, stdout, stderr, error: errorMessage(error) }));
      child.once("close", code => finish({ code, stdout, stderr, ...(timedOut ? { timedOut } : {}) }));
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    }),
  };
}

export const storeOf = (ctx: AutopilotContext, deps: AutopilotDeps, now: () => Date = deps.now) =>
  new AutopilotStore(ctx.root, { now, isAlive: deps.isAlive, processStart: deps.processStart });
export const probeOf = (deps: AutopilotDeps) => ({ isAlive: deps.isAlive, startedAt: deps.processStart });

export async function loadSources(root: string): Promise<{ planning: Planning; projects: Project[] }> {
  try {
    const [planning, dashboard] = await Promise.all([new PlanningStore(root).get(), new LocalStore(root).load()]);
    return { planning, projects: dashboard.projects };
  } catch (error) {
    throw new CliError("STORE_UNREADABLE", `Linear 또는 Dashboard 상태를 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" });
  }
}
