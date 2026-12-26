// The `reels` entry point: routes argv to a built-in or a tool, turns the first
// signal into an abort, and writes the one JSON document (or plain text) to stdout.
import { errorMessage } from "../../shared/lib/errors";
import { runTool } from "./call";
import {
  builtinFor,
  builtinCommands,
  builtins,
  helpTopics,
  type Scope,
  type Success,
} from "./builtins";
import { largeOutput, largeOutputWarning } from "./large-output";
import {
  CliError,
  exitCodes,
  failureDocument,
  serialize,
  type ErrorDetails,
} from "./outcome";
import { didYouMean, resolveTool, type CliIO } from "./tool-command";
import { groupList, isToolGroup } from "./tool-groups";

// The built-in table lives in builtins.ts; callers and tests still read it here.
export { builtinCommands, builtins, helpTopics };
export type { Scope, Success };

/** Where to go from a word that is no command but that agents try as one. */
function insteadOf(word: string): ErrorDetails {
  if (word === "workflow")
    return {
      next: ["reels help agent workflow"],
      hint: "Workflows are not a reels command. Without the workflow MCP tools, run them from the repository root: npm run --silent workflow -- <action>, such as list or get <runId>.",
    };
  return isToolGroup(word) ? { next: [groupList(word)] } : {};
}

async function route(
  argv: string[],
  io: CliIO,
  scope: Scope,
): Promise<Success> {
  const [command, ...rest] = argv;
  if (command === undefined) return route(["--help"], io, scope);
  const builtin = builtinFor(command);
  if (builtin)
    return builtin.run(rest, {
      io,
      scope,
      route: (next) => route(next, io, scope),
    });
  const tool = resolveTool(command);
  if (tool) return runTool(tool, rest, io, scope);
  throw new CliError("USAGE", `Unknown command: ${command}`, {
    didYouMean: didYouMean(command, builtinCommands),
    usage: "reels --help",
    ...insteadOf(command),
  });
}

const interrupts = {
  SIGHUP: exitCodes.hangup,
  SIGINT: exitCodes.interrupted,
  SIGTERM: exitCodes.terminated,
} as const;
type Interrupt = keyof typeof interrupts;

/** Turns the first signal into an abort. A second one gets the default behavior, so a stuck exit can still be killed. */
function watchSignals() {
  const controller = new AbortController();
  let received: Interrupt | undefined;
  const listeners = (Object.keys(interrupts) as Interrupt[]).map(
    (signal) => [signal, () => receive(signal)] as const,
  );
  const stop = () => {
    for (const [signal, listener] of listeners) process.off(signal, listener);
  };
  const receive = (signal: Interrupt) => {
    stop();
    received = signal;
    controller.abort();
  };
  for (const [signal, listener] of listeners) process.on(signal, listener);
  const raised = new Promise<never>((_resolve, reject) =>
    controller.signal.addEventListener("abort", () =>
      reject(new Error("interrupted")),
    ),
  );
  return { signal: controller.signal, raised, stop, received: () => received };
}

/** What a signal means depends on how far the command got; see the exit code table. */
function interruption(signal: Interrupt, { wait, inFlight }: Scope) {
  const exitCode = interrupts[signal];
  if (wait)
    return new CliError(
      "INTERRUPTED",
      "Stopped waiting; the render keeps running in the app.",
      { ...wait, exitCode },
    );
  if (inFlight)
    return new CliError("INTERRUPTED", "Stopped before the result was known.", {
      ...inFlight,
      exitCode,
    });
  return new CliError("INTERRUPTED", "Stopped before anything was sent.", {
    exitCode,
    retry: "safe",
    writeOutcome: "not_applied",
  });
}

export async function run(argv: string[], io: CliIO): Promise<number> {
  const signals = watchSignals();
  const scope: Scope = { signal: signals.signal };
  const write = (document: unknown) => {
    const { text, omitted } = serialize(document);
    if (omitted)
      io.stderr(
        `reels: replaced ${omitted} data URL value(s) in the result; stdout never carries base64.\n`,
      );
    io.stdout(text + "\n");
  };
  try {
    // The race ends the command even if what it was doing cannot be aborted.
    const { tool, data, raw, exitCode, smaller } = await Promise.race([
      route(argv, io, scope),
      signals.raised,
    ]);
    signals.stop();
    if (exitCode !== undefined) return exitCode;
    // Text for people goes through the same writer, so a failed write still exits 11.
    if (raw !== undefined) io.stdout(raw.endsWith("\n") ? raw : raw + "\n");
    else {
      const answer = { ok: true, ...(tool ? { tool } : {}) };
      const { length } = serialize({ ...answer, data }).text;
      // Before the data, so that a cut preview still shows it.
      const warnings = length > largeOutput ? [largeOutputWarning(length, smaller)] : undefined;
      write({ ...answer, ...(warnings ? { warnings } : {}), data });
    }
    return exitCodes.ok;
  } catch (error) {
    signals.stop();
    const signal = signals.received();
    if (signal && scope.settle) await scope.settle.catch(() => {});
    const failure = signal
      ? interruption(signal, scope)
      : error instanceof CliError
        ? error
        : new CliError("INTERNAL", errorMessage(error));
    const { exitCode, document } = failureDocument(failure, scope);
    io.stderr(
      `reels: ${failure.code}: ${failure.message.replace(/\s+/g, " ")}\n`,
    );
    write(document);
    return exitCode;
  }
}
