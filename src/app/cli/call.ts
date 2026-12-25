// The `reels call <tool>` command: run one tool with parsed arguments and report the result.
import { z } from "zod";
import {
  toolDefinitions,
  type ToolName,
} from "../../features/agent-tools";
import type { RenderJob } from "../../domain/editing/editor";
import { callAgent } from "../../shared/lib/agent-socket";
import { guidance, idGuidance, stateRead } from "./call-guidance";
import { requireTool, toolHelp } from "./call-tools";
import { waitForJob } from "./call-wait";
import { checkOutputPath, saveImage } from "./image-output";
import {
  agentFailure,
  CliError,
  exitCodeMeanings,
  exitCodes,
  type ErrorDetails,
} from "./outcome";
import { plainExitCodes } from "./plain";
import { maxCallSeconds, profileRoot } from "./status";
import {
  issueSummary,
  maxWaitSeconds,
  parseToolArgs,
  readToolInput,
  secondsOption,
  toolArgOptions,
  toolCliOption,
  toolUsage,
  wantsHelp,
  type CliIO,
} from "./tool-command";

export type { BuiltinSummary } from "./call-tools";
export {
  asText,
  runToolsCommand,
  toolHelp,
  toolsHelp,
  toolsOptions,
  toolsUsage,
} from "./call-tools";

const defaultCallSeconds = 180;

export type JobWait = ErrorDetails & { jobId: string; job: RenderJob };
export type CallScope = {
  signal: AbortSignal;
  tool?: ToolName;
  readOnly?: boolean;
  inFlight?: ErrorDetails;
  wait?: JobWait;
};
export type CallSuccess = {
  tool?: ToolName;
  data: unknown;
  raw?: string;
  exitCode?: number;
};

type Input = Record<string, any>;

export const callUsage =
  "reels call <name|slug> [--input <json|-> | --input-file <path> | schema flags]";
export const callHelp = `Usage: ${callUsage}
Calls any tool. List them with: reels tools
Example: reels call reels_get_project --input '{"projectId":"<uuid>"}'
Example: reels call reels_update_project --input - < input.json`;

const showHelp = (text: string): CallSuccess => ({ data: { help: text } });

export async function runTool(
  name: ToolName,
  args: string[],
  io: CliIO,
  scope: CallScope,
): Promise<CallSuccess> {
  const definition = toolDefinitions[name];
  scope.tool = name;
  scope.readOnly = definition.readOnly;
  if (wantsHelp(args, toolArgOptions(name))) return showHelp(toolHelp(name));
  const parsed = parseToolArgs(name, args);
  const timeoutMs =
    secondsOption(parsed.timeout, "--timeout", maxCallSeconds) ??
    defaultCallSeconds * 1000;
  const waitLimitMs = secondsOption(
    parsed.waitTimeout,
    "--wait-timeout",
    maxWaitSeconds,
  );
  const raw = await readToolInput(parsed, io);
  const checked = (definition.input as z.ZodType).safeParse(raw);
  if (!checked.success)
    throw new CliError(
      "INVALID_INPUT",
      issueSummary(name, checked.error.issues),
      {
        issues: checked.error.issues.map(({ path, message }) => ({
          path,
          message,
        })),
        usage: toolUsage(name),
        ...idGuidance(name, checked.error.issues),
      },
    );
  const imageField = toolCliOption(name).imageField;
  const target =
    parsed.out === undefined
      ? undefined
      : await checkOutputPath(parsed.out, io);
  const root = profileRoot(io);
  const input = checked.data as Input;
  scope.inFlight = definition.readOnly
    ? { retry: "safe" }
    : {
        retry: "inspect_first",
        writeOutcome: "unknown",
        next: [stateRead(name, input)],
        hint: "The app may still apply this write. Check its state before repeating it.",
      };
  let data: unknown;
  try {
    data = await callAgent(root, name, input, {
      timeoutMs,
      signal: scope.signal,
    });
  } catch (error) {
    throw agentFailure(error, (code) => guidance(code, input, name));
  }
  if (target && imageField) data = await saveImage(data, imageField, target);
  if (parsed.wait)
    data = await waitForJob(data, {
      root,
      io,
      scope,
      timeoutMs,
      waitLimitMs,
      applied: !definition.readOnly,
    });
  return { tool: name, data: data ?? null };
}

export function exitCodeHelp(plain: boolean): CallSuccess {
  const rows = Object.entries(exitCodes).map(([name, code]) => ({
    code,
    name,
    meaning: exitCodeMeanings[name as keyof typeof exitCodes],
  }));
  if (plain) return { data: null, raw: plainExitCodes(rows) };
  return {
    data: {
      help: rows.map(({ code, meaning }) => `${code}  ${meaning}`).join("\n"),
      exitCodes: rows,
    },
  };
}

export async function runCallCommand(
  args: string[],
  io: CliIO,
  scope: CallScope,
  builtinCommands: readonly string[],
): Promise<CallSuccess> {
  if (args[0] === undefined || args[0].startsWith("-")) {
    if (wantsHelp(args)) return showHelp(callHelp);
    throw new CliError("USAGE", "call needs a tool name.", {
      usage: callUsage,
    });
  }
  return runTool(
    requireTool(args[0], builtinCommands),
    args.slice(1),
    io,
    scope,
  );
}
