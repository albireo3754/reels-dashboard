import { parseArgs } from "node:util";
import { errorMessage } from "../../../shared/lib/errors";
import { execute } from "../../../backend/autopilot/autopilot-execute";
import { refreshLinearCopy } from "../../../backend/autopilot/autopilot-linear";
import { defaultDeps, type AutopilotDeps } from "../../../backend/autopilot/autopilot-shared";
import { tick } from "../../../backend/autopilot/autopilot-tick";
import { CliError, type ErrorDetails } from "../outcome";
import { inbox, pause, resolveKey, resume, runManual, status, today } from "./autopilot-commands";
import { autopilotFailure } from "./autopilot-errors";
import { connectLinear, disconnectLinear, type AutopilotCommandContext } from "./autopilot-linear-key";

export type CommandScope = { readOnly?: boolean; inFlight?: ErrorDetails };
export type CommandResult = { data: unknown };

export const autopilotUsage = "reels autopilot <status|inbox|tick|run|today|resolve|pause|resume|refresh-linear|connect-linear|disconnect-linear|execute> [options]";
export const autopilotHelp = `Usage: ${autopilotUsage}
After-work autopilot: Linear/Dashboard queue, at most 3 automatic reservations, one item for after work.
  status                          Queue, occupancy, automatic slots, freshness, pause and last tick. Read-only.
  inbox                           Every review item in queue order: what holds it, where it closes, what resolve leaves. Read-only.
  tick [--dry-run] [--refresh-only] [--now <iso>]
                                  The automatic path a scheduler runs. --dry-run changes nothing and starts nothing.
                                  --refresh-only renews the Linear copy and today.md only, at any hour; it never reserves work.
  run --manual <key>...           Start named items now. Ignores the slot limit; refused when REELS_AUTOPILOT_AUTOMATED=1.
  today                           Print the one item to look at and write <profile>/autopilot/today.md.
  resolve <key>                   Close an awaiting_review reservation.
  pause [--reason <text>]         Stop automatic ticks from starting work.
  resume                          Allow them again (also after a limit pause).
  refresh-linear [--dry-run]      Model-free Linear read (Keychain key): counts and states only. Saves the copy unless --dry-run.
  connect-linear                  Terminal only. Stores the Linear API key in the Keychain; macOS asks for it, never an argument.
  disconnect-linear               Deletes that Keychain item only.
  execute --run <id>              Internal: the executor a tick or manual run starts.
Works without the app. REELS_USER_DATA selects the profile. Never prints credentials.
Example: reels autopilot tick --dry-run`;
const subcommands = ["status", "inbox", "tick", "run", "today", "resolve", "pause", "resume", "refresh-linear", "connect-linear", "disconnect-linear", "execute"] as const;
const optionsFor = {
  status: {}, inbox: {}, today: {}, resume: {}, resolve: {}, "connect-linear": {}, "disconnect-linear": {},
  "refresh-linear": { "dry-run": { type: "boolean" } },
  tick: { "dry-run": { type: "boolean" }, "refresh-only": { type: "boolean" }, now: { type: "string" } },
  run: { manual: { type: "boolean" } },
  pause: { reason: { type: "string" } },
  execute: { run: { type: "string" } },
} as const;
export const autopilotWords = () => [...subcommands, "--dry-run", "--refresh-only", "--now", "--manual", "--reason", "--run", "--help"];
export const autopilotValueWords = () => ["--now", "--reason", "--run"];

function parse<T extends keyof typeof optionsFor>(name: T, args: string[]) {
  try {
    const { values, positionals } = parseArgs({ args, options: optionsFor[name] as never, allowPositionals: true, strict: true });
    return { values: values as Record<string, string | boolean | undefined>, positionals };
  } catch (error) {
    throw new CliError("USAGE", errorMessage(error).split(/\n|\. /)[0], { usage: autopilotUsage });
  }
}

export async function autopilotCommand(args: string[], ctx: AutopilotCommandContext, scope: CommandScope, deps: AutopilotDeps = defaultDeps(ctx)): Promise<CommandResult> {
  try {
    return await runCommand(args, ctx, scope, deps);
  } catch (error) {
    throw autopilotFailure(error);
  }
}

async function runCommand(args: string[], ctx: AutopilotCommandContext, scope: CommandScope, deps: AutopilotDeps): Promise<CommandResult> {
  const [name, ...rest] = args;
  if (name === undefined || name === "--help" || name === "-h" || rest.includes("--help")) return { data: { help: autopilotHelp } };
  if (!(subcommands as readonly string[]).includes(name))
    throw new CliError("USAGE", `Unknown autopilot command: ${name}`, { usage: autopilotUsage, didYouMean: [...subcommands] });
  const command = name as (typeof subcommands)[number];
  const { values, positionals } = parse(command, rest);
  const none = () => { if (positionals.length) throw new CliError("USAGE", `${command} takes no arguments.`, { usage: autopilotUsage }); };
  scope.readOnly = command === "status" || command === "inbox" || ((command === "tick" || command === "refresh-linear") && values["dry-run"] === true);
  switch (command) {
    case "status": none(); return { data: await status(ctx, deps) };
    case "inbox": none(); return { data: await inbox(ctx, deps) };
    case "tick": {
      none();
      const given = values.now as string | undefined;
      if (given !== undefined && !Number.isFinite(Date.parse(given))) throw new CliError("USAGE", "--now must be an ISO date-time.", { usage: autopilotUsage });
      const refreshOnly = values["refresh-only"] === true;
      // A refresh-only tick reserves nothing, so running it again is harmless.
      scope.inFlight = refreshOnly
        ? { retry: "safe", writeOutcome: "unknown", next: ["reels autopilot status"] }
        : { retry: "inspect_first", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await tick(ctx, { dryRun: values["dry-run"] === true, refreshOnly, ...(given ? { now: new Date(given) } : {}) }, deps) };
    }
    case "run":
      if (values.manual !== true) throw new CliError("USAGE", "run은 --manual만 지원해요. 자동 실행은 tick이 시작해요.", { usage: autopilotUsage });
      scope.inFlight = { retry: "inspect_first", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await runManual(ctx, positionals, deps) };
    case "today": none(); return { data: await today(ctx, deps) };
    case "resolve":
      if (positionals.length !== 1) throw new CliError("USAGE", "resolve needs exactly one key.", { usage: autopilotUsage });
      return { data: await resolveKey(ctx, positionals[0], deps) };
    case "pause": none(); return { data: await pause(ctx, (values.reason as string | undefined) ?? "manual", deps) };
    case "resume": none(); return { data: await resume(ctx, deps) };
    case "refresh-linear":
      none();
      scope.inFlight = { retry: "safe", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await refreshLinearCopy(ctx, { dryRun: values["dry-run"] === true }, deps) };
    case "connect-linear": none(); return { data: await connectLinear(ctx, deps) };
    case "disconnect-linear": none(); return { data: await disconnectLinear(deps) };
    case "execute": {
      none();
      const run = values.run as string | undefined;
      if (!run || !/^[A-Za-z0-9_-]+$/.test(run)) throw new CliError("USAGE", "execute needs --run <id>.", { usage: autopilotUsage });
      scope.inFlight = { retry: "no", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await execute(ctx, run, deps) };
    }
  }
}
