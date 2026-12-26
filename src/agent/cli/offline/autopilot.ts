import { execute } from "../../../backend/autopilot/autopilot-execute";
import { refreshLinearCopy } from "../../../backend/autopilot/autopilot-linear";
import { defaultDeps, type AutopilotDeps } from "../../../backend/autopilot/autopilot-shared";
import { tick } from "../../../backend/autopilot/autopilot-tick";
import { actionOf, type CommandRecord, type Scope } from "../command";
import { CliError, type ErrorDetails } from "../outcome";
import { profileRoot } from "../status";
import { inbox, pause, resolveKey, resume, runManual, status, today } from "./autopilot-commands";
import { autopilotFailure } from "./autopilot-errors";
import { connectLinear, disconnectLinear, type AutopilotCommandContext } from "./autopilot-linear-key";

export type AutopilotCall = { ctx: AutopilotCommandContext; deps: AutopilotDeps; scope: Pick<Scope, "inFlight"> };

const action = actionOf<AutopilotCall>();
const linearDryRun = { type: "boolean", summary: "Read and count only; the saved copy stays as it is." } as const;
/** What an interruption reports once the work may have started. */
const started = (retry: ErrorDetails["retry"]): ErrorDetails => ({
  retry,
  writeOutcome: "unknown",
  next: ["reels autopilot status"],
});

export const autopilot: CommandRecord<AutopilotCall> = {
  name: "autopilot",
  summary: "After-work queue: at most 3 automatic reservations, manual runs, and one item for today.",
  needsApp: false,
  guide: "autopilot",
  notes: "REELS_USER_DATA selects the profile. Never prints credentials.",
  examples: ["reels autopilot status", "reels autopilot tick --dry-run"],
  context: ({ io, scope }) => {
    const ctx: AutopilotCommandContext = {
      root: profileRoot(io),
      env: io.env,
      script: io.script,
      interactive: Boolean(io.stdin().isTTY) && Boolean(process.stdout.isTTY),
    };
    return { ctx, deps: defaultDeps(ctx), scope };
  },
  failure: (error) => autopilotFailure(error),
  actions: {
    status: action({
      summary: "Queue, occupancy, automatic slots, freshness, pause and last tick.",
      options: {},
      readOnly: true,
      examples: ["reels autopilot status"],
      run: async ({ ctx, deps }) => ({ data: await status(ctx, deps) }),
    }),
    inbox: action({
      summary: "Every review item in queue order: what holds it, where it closes, what resolve leaves.",
      options: {},
      readOnly: true,
      examples: ["reels autopilot inbox"],
      run: async ({ ctx, deps }) => ({ data: await inbox(ctx, deps) }),
    }),
    tick: action({
      summary: "The automatic path a scheduler runs: renew the Linear copy, then reserve and start work.",
      notes: "A tick that is held back says why in result and reason and still exits 0.",
      options: {
        "dry-run": { type: "boolean", summary: "Change nothing and start nothing." },
        "refresh-only": {
          type: "boolean",
          summary: "Renew the Linear copy and today.md only, at any hour; it never reserves work.",
        },
        now: { type: "string", value: "iso", summary: "Decide as of this time. Default: now." },
      },
      readOnly: (values) => values["dry-run"] === true,
      effects: { openWorld: true },
      examples: ["reels autopilot tick --dry-run", "reels autopilot tick --refresh-only"],
      run: async ({ ctx, deps, scope }, values) => {
        const { now } = values;
        if (now !== undefined && !Number.isFinite(Date.parse(now))) throw new CliError("USAGE", "--now must be an ISO date-time.");
        const refreshOnly = values["refresh-only"] === true;
        // A refresh-only tick reserves nothing, so running it again is harmless.
        scope.inFlight = started(refreshOnly ? "safe" : "inspect_first");
        return {
          data: await tick(ctx, { dryRun: values["dry-run"] === true, refreshOnly, ...(now ? { now: new Date(now) } : {}) }, deps),
        };
      },
    }),
    run: action({
      summary: "Start named items now. Ignores the slot limit; refused when REELS_AUTOPILOT_AUTOMATED=1.",
      positionals: [{ name: "key", rest: true, summary: "Keys from .data.queue of reels autopilot status." }],
      usage: "--manual <key>...",
      options: {
        manual: { type: "boolean", summary: "Required: a person named these items. Automatic work starts from tick." },
      },
      readOnly: false,
      effects: { openWorld: true },
      examples: ["reels autopilot run --manual linear:sample"],
      run: async ({ ctx, deps, scope }, { manual }, keys) => {
        if (!manual) throw new CliError("USAGE", "run은 --manual만 지원해요. 자동 실행은 tick이 시작해요.");
        scope.inFlight = started("inspect_first");
        return { data: await runManual(ctx, keys, deps) };
      },
    }),
    today: action({
      summary: "Print the one item to look at and write <profile>/autopilot/today.md.",
      options: {},
      readOnly: false,
      examples: ["reels autopilot today"],
      run: async ({ ctx, deps }) => ({ data: await today(ctx, deps) }),
    }),
    resolve: action({
      summary: "Close an awaiting_review reservation.",
      positionals: [{ name: "key", summary: "From reels autopilot inbox." }],
      options: {},
      readOnly: false,
      examples: ["reels autopilot resolve linear:sample"],
      run: async ({ ctx, deps }, _values, [key]) => ({ data: await resolveKey(ctx, key, deps) }),
    }),
    pause: action({
      summary: "Stop automatic ticks from starting work.",
      options: { reason: { type: "string", value: "text", summary: "Shown by status. Default: manual." } },
      readOnly: false,
      examples: ['reels autopilot pause --reason "travel"'],
      run: async ({ ctx, deps }, { reason = "manual" }) => ({ data: await pause(ctx, reason, deps) }),
    }),
    resume: action({
      summary: "Allow them again, also after a limit pause.",
      options: {},
      readOnly: false,
      examples: ["reels autopilot resume"],
      run: async ({ ctx, deps }) => ({ data: await resume(ctx, deps) }),
    }),
    "refresh-linear": action({
      summary: "Model-free Linear read (Keychain key) that saves the copy; prints counts and states only.",
      options: { "dry-run": linearDryRun },
      readOnly: (values) => values["dry-run"] === true,
      effects: { openWorld: true },
      examples: ["reels autopilot refresh-linear --dry-run"],
      run: async ({ ctx, deps, scope }, values) => {
        scope.inFlight = started("safe");
        return { data: await refreshLinearCopy(ctx, { dryRun: values["dry-run"] === true }, deps) };
      },
    }),
    "connect-linear": action({
      summary: "Terminal only. Stores the Linear API key in the Keychain; macOS asks for it, never an argument.",
      options: {},
      readOnly: false,
      effects: { openWorld: true },
      examples: ["reels autopilot connect-linear"],
      run: async ({ ctx, deps }) => ({ data: await connectLinear(ctx, deps) }),
    }),
    "disconnect-linear": action({
      summary: "Deletes that Keychain item only.",
      options: {},
      readOnly: false,
      effects: { destructive: true },
      examples: ["reels autopilot disconnect-linear"],
      run: async ({ deps }) => ({ data: await disconnectLinear(deps) }),
    }),
    execute: action({
      summary: "The executor that a tick or a manual run starts in the background.",
      hidden: true,
      options: { run: { type: "string", value: "id", required: true, summary: "The reserved run." } },
      readOnly: false,
      effects: { openWorld: true },
      examples: [],
      run: async ({ ctx, deps, scope }, { run }) => {
        if (!/^[A-Za-z0-9_-]+$/.test(run)) throw new CliError("USAGE", "--run must be a run id.");
        scope.inFlight = started("no");
        return { data: await execute(ctx, run, deps) };
      },
    }),
  },
};
