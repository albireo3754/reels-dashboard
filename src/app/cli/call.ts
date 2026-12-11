import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  agentGuidance,
  toolDefinitions,
  type ToolName,
} from "../../features/agent-tools";
import type { RenderJob } from "../../shared/editor";
import { callAgent } from "../../shared/lib/agent-socket";
import { checkOutputPath, saveImage } from "./image-output";
import {
  agentFailure,
  CliError,
  exitCodeMeanings,
  exitCodes,
  type ErrorDetails,
  type Guidance,
} from "./outcome";
import {
  plainExitCodes,
  plainToolDetail,
  plainToolList,
  takePlain,
} from "./plain";
import { maxCallSeconds, openApp, profileRoot } from "./status";
import {
  closest,
  didYouMean,
  issueSummary,
  maxWaitSeconds,
  parseOptions,
  parseToolArgs,
  readToolInput,
  resolveTool,
  secondsOption,
  toolArgOptions,
  toolCliOption,
  toolExample,
  toolFlags,
  toolNames,
  toolOptionDocs,
  toolSchema,
  toolSlug,
  toolUsage,
  wantsHelp,
  type CliIO,
} from "./tool-command";
import {
  toolGroupIds,
  toolGroupOf,
  toolGroups,
  type ToolGroup,
} from "./tool-groups";

const defaultCallSeconds = 180;
const defaultPollMs = 1000;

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
export type BuiltinSummary = { command: string; summary: string };

type Input = Record<string, any>;

export const toolsUsage = "reels tools [<name|slug> | --group <id>]";
export const toolsOptions = { group: { type: "string" } } as const;
export const toolsHelp = `Usage: ${toolsUsage}
Lists every tool and built-in command, or prints one tool's input schema and flags.
--group <id>  Only the tools in one domain group. Groups: ${toolGroupIds.join(", ")}.
--plain       Text for people instead of JSON; failures stay JSON. Also: reels help --plain [<name>].
Example: reels tools start-render
Example: reels tools --group render`;

export const callUsage =
  "reels call <name|slug> [--input <json|-> | --input-file <path> | schema flags]";
export const callHelp = `Usage: ${callUsage}
Calls any tool. List them with: reels tools
Example: reels call reels_get_project --input '{"projectId":"<uuid>"}'
Example: reels call reels_update_project --input - < input.json`;

const shellArg = (value: unknown) => {
  const text = String(value);
  return /^[\w@%+=:,./-]+$/.test(text)
    ? text
    : `'${text.replaceAll("'", `'\\''`)}'`;
};

const showHelp = (text: string): CallSuccess => ({ data: { help: text } });

/** Writes whose input names nothing to read back; `reels status` covers the rest. */
const listReads: Partial<Record<ToolName, string>> = {
  reels_import_video: "reels list-projects",
  reels_import_photos_video: "reels list-projects",
  reels_merge_projects: "reels list-projects",
  // The entry may not exist yet, so get-content could be a dead end.
  reels_upsert_content: "reels list-projects",
  reels_form_create: "reels forms-list",
  reels_extract_blog_reference: "reels list-blog-references",
  reels_link_blog_reference: "reels list-blog-references",
  reels_unlink_blog_reference: "reels list-blog-references",
  reels_create_blog_comment: "reels list-blog-comments",
  reels_update_blog_comment: "reels list-blog-comments",
  reels_remove_blog_comment: "reels list-blog-comments",
  reels_set_schedule: "reels get-schedules",
  reels_run_schedule_now: "reels get-schedule-runs",
};

/** The read that shows what a write touched, filled in from the input it sent. */
function stateRead(tool: ToolName, input: Input) {
  // A render's project does not say whether its job started; the job list does.
  if (tool === "reels_start_render") return "reels status";
  if (tool === "reels_cancel_icloud_download" && input.jobId)
    return `reels get-icloud-download-job --job-id ${shellArg(input.jobId)}`;
  if (input.jobId)
    return `reels get-render-job --job-id ${shellArg(input.jobId)}`;
  if (input.formId) return `reels form-get --form-id ${shellArg(input.formId)}`;
  const id = input.projectId ?? input.reuse?.projectId;
  if (id === undefined) return listReads[tool] ?? "reels status";
  if (tool === "reels_start_analysis" || tool === "reels_correct_analysis")
    return `reels search-analysis --project-id ${shellArg(id)}`;
  // Editing tools take a uuid and content tools a dashboard id; the two are not interchangeable.
  const editing =
    input.reuse ||
    toolFlags(tool).some(
      ({ property, format }) => property === "projectId" && format === "uuid",
    );
  return `reels ${editing ? "get-project" : "get-content"} --project-id ${shellArg(id)}`;
}

/** What an agent can do next, filled in from the input it just sent. */
function guidance(code: string, input: Input, tool: ToolName): Guidance {
  if (code === "STALE_PROJECT") {
    const id = input.projectId ?? input.reuse?.projectId;
    return {
      next: [
        id
          ? `reels get-project --project-id ${shellArg(id)}`
          : "reels list-projects",
      ],
    };
  }
  if (code === "STALE_DASHBOARD")
    return {
      next: ["reels list-projects"],
      hint: "Use .data.dashboard.updatedAt as expectedUpdatedAt.",
    };
  if (code === "CONTEXT_REVISION_REQUIRED" || /^STALE_/.test(code)) {
    const read = stateRead(tool, input);
    return {
      next: [read],
      ...(/ (form-get|search-analysis) /.test(read)
        ? { hint: "Use .data.revision as expectedRevision." }
        : {}),
    };
  }
  if (code === "JOB_NOT_FOUND" || code === "COPY_NOT_FOUND")
    return { next: ["reels get-app-state"] };
  if (code === "RENDER_JOB_NOT_FOUND") return { next: ["reels status"] };
  if (code === "APP_OFFLINE") return { next: ["reels status"], hint: openApp };
  if (code === "UNKNOWN_TOOL")
    return {
      hint: "Rebuild and restart Reels Dashboard; the running app predates this tool.",
    };
  return {};
}

const firstSentence = (text: string) =>
  text.split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e)\.)\s/)[0];

const toolEntry = (name: ToolName) => ({
  name,
  command: `reels ${toolSlug(name)}`,
  readOnly: toolDefinitions[name].readOnly,
  summary: firstSentence(toolDefinitions[name].description),
  group: toolGroupOf[name],
});
const groupSummaries = toolGroupIds.map((id) => ({
  id,
  summary: toolGroups[id],
  count: toolNames.filter((name) => toolGroupOf[name] === id).length,
}));
const isGroupFlag = (arg: string) =>
  arg === "--group" || arg.startsWith("--group=");

/** `--group <id>`, or undefined when the list is not filtered. */
function groupFilter(args: string[]): ToolGroup | undefined {
  if (!args.some(isGroupFlag)) {
    if (args.length > 1 || args[0]?.startsWith("-"))
      throw new CliError("USAGE", "tools takes at most one tool name.", {
        usage: toolsUsage,
      });
    return undefined;
  }
  if (args.some((arg, i) => !arg.startsWith("-") && args[i - 1] !== "--group"))
    throw new CliError(
      "USAGE",
      "--group filters the tool list; it does not take a tool name.",
      { usage: toolsUsage },
    );
  const { group } = parseOptions(args, toolsOptions, toolsUsage);
  if (group !== undefined && Object.hasOwn(toolGroups, group))
    return group as ToolGroup;
  throw new CliError(
    "USAGE",
    `Unknown group: ${group}. Groups: ${toolGroupIds.join(", ")}.`,
    { didYouMean: closest(group ?? "", toolGroupIds), usage: toolsUsage },
  );
}

/** The help text of a result, as text for people when asked for. */
export function asText(
  result: CallSuccess,
  plain: boolean,
  usage: string,
): CallSuccess {
  if (!plain) return result;
  const help = (result.data as { help?: unknown } | null)?.help;
  if (typeof help === "string") return { data: null, raw: help };
  throw new CliError("USAGE", "--plain only applies to help text.", {
    usage,
  });
}

export function runToolsCommand(
  argv: string[],
  scope: CallScope,
  context: {
    builtinSummaries: readonly BuiltinSummary[];
    builtinCommands: readonly string[];
    helpUsage: string;
  },
): CallSuccess {
  scope.readOnly = true;
  const { plain, rest: args } = takePlain(argv, toolsUsage);
  if (wantsHelp(args))
    return asText(showHelp(toolsHelp), plain, context.helpUsage);
  const group = groupFilter(args);
  if (!args.length || group) {
    const names = group
      ? toolNames.filter((name) => toolGroupOf[name] === group)
      : toolNames;
    if (plain)
      return {
        data: null,
        raw: plainToolList(
          names.map(toolEntry),
          [...context.builtinSummaries],
          group,
        ),
      };
    return {
      data: {
        guidance: agentGuidance,
        builtins: context.builtinSummaries,
        count: names.length,
        tools: names.map(toolEntry),
        groups: groupSummaries,
        ...(group ? { group } : {}),
      },
    };
  }
  const name = requireTool(args[0], context.builtinCommands);
  if (plain) return { data: null, raw: plainToolDetail(name) };
  return {
    data: {
      name,
      command: `reels ${toolSlug(name)}`,
      readOnly: toolDefinitions[name].readOnly,
      description: toolDefinitions[name].description,
      inputSchema: toolSchema(name),
      flags: toolFlags(name),
      cliOptions: toolOptionDocs(name),
      example: toolExample(name),
      group: toolGroupOf[name],
    },
  };
}

function requireTool(value: string, builtinCommands: readonly string[]) {
  const name = resolveTool(value);
  if (name) return name;
  if (builtinCommands.includes(value))
    throw new CliError("UNKNOWN_TOOL", `${value} is a command, not a tool.`, {
      next: [`reels help ${value}`],
    });
  throw new CliError("UNKNOWN_TOOL", `Unknown tool: ${value}`, {
    didYouMean: didYouMean(value, [...builtinCommands]),
    next: ["reels tools"],
  });
}

export function toolHelp(name: ToolName) {
  return [
    `reels ${toolSlug(name)}${toolDefinitions[name].readOnly ? " (read-only)" : ""}`,
    toolDefinitions[name].description,
    `Usage: ${toolUsage(name)}`,
    `Example: ${toolExample(name)}`,
    ...toolFlags(name).flatMap(({ flag, description }) =>
      description ? [`  ${flag}  ${description}`] : [],
    ),
    ...toolOptionDocs(name).map(
      ({ flag, value, summary }) =>
        `  ${flag}${value ? ` ${value}` : ""}  ${summary}`,
    ),
    `Schema: reels tools ${toolSlug(name)}`,
    `Group: ${toolGroupOf[name]} (reels tools --group ${toolGroupOf[name]})`,
  ].join("\n");
}

/** Where a malformed id usually came from, by the flag that rejected it. */
const idSources: Record<string, Guidance> = {
  projectId: {
    next: ["reels list-projects"],
    hint: "This flag takes an editing project id: .data.editorProjects[].id, not a dashboard id.",
  },
  jobId: { next: ["reels status"] },
  copyId: {
    next: ["reels get-app-state"],
    hint: "Use a copyId from icloudDownloads.copies.",
  },
  formId: { next: ["reels forms-list"] },
};
function idGuidance(name: ToolName, issues: readonly z.core.$ZodIssue[]) {
  const flag = toolFlags(name).find(
    ({ property, format }) =>
      format === "uuid" &&
      issues.some(({ path }) => path.length === 1 && path[0] === property),
  );
  return flag ? idSources[flag.property] : undefined;
}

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

/** Exhaustive in both directions, so a state added to `RenderJob` fails the type check here. */
const renderStates = {
  running: true,
  completed: true,
  cancelled: true,
  failed: true,
} satisfies Record<RenderJob["state"], true>;

function asJob(value: unknown): RenderJob {
  const job = value as Partial<RenderJob> | null;
  if (
    typeof job?.id !== "string" ||
    !Object.hasOwn(renderStates, job.state ?? "")
  )
    throw new CliError("RESPONSE_INVALID", "App response is not a render job.");
  return job as RenderJob;
}

type WaitOptions = {
  root: string;
  io: CliIO;
  scope: CallScope;
  timeoutMs: number;
  waitLimitMs?: number;
  /** True when this command started the job, so later errors must not read as "not applied". */
  applied: boolean;
};

/** Follows a job to a terminal state. Never cancels it: the app owns the job. */
async function waitForJob(value: unknown, options: WaitOptions) {
  const { root, io, scope, timeoutMs, waitLimitMs, applied } = options;
  let job = asJob(value);
  const jobId = job.id;
  const context = {
    jobId,
    next: [`reels get-render-job --job-id ${jobId} --wait`],
    ...(applied ? { writeOutcome: "applied" as const } : {}),
  };
  scope.wait = { ...context, job, retry: "safe" };
  const limit = new AbortController();
  const stopped = AbortSignal.any([scope.signal, limit.signal]);
  const timer =
    waitLimitMs === undefined
      ? undefined
      : setTimeout(() => limit.abort(), waitLimitMs);
  /** `run` turns a signal into its own report, so only the wait limit is worded here. */
  const stopIfAsked = () => {
    if (limit.signal.aborted)
      throw new CliError(
        "WAIT_TIMEOUT",
        "Stopped waiting; the render keeps running in the app.",
        { ...context, job },
      );
    scope.signal.throwIfAborted();
  };
  let last = "";
  try {
    io.stderr(`reels: waiting for render job ${jobId}\n`);
    while (true) {
      const line =
        `${job.state} ${job.phase ?? ""} ${job.progress ?? ""}`.trim();
      if (line !== last) io.stderr(`reels: ${jobId} ${line}\n`);
      last = line;
      if (job.state !== "running") break;
      await delay(io.pollMs ?? defaultPollMs, undefined, {
        signal: stopped,
      }).catch(() => {});
      stopIfAsked();
      try {
        job = asJob(
          await callAgent(
            root,
            "reels_get_render_job",
            { jobId },
            { timeoutMs, signal: stopped },
          ),
        );
        scope.wait.job = job;
      } catch (error) {
        stopIfAsked();
        const failure =
          error instanceof CliError
            ? error
            : agentFailure(error, (code) =>
                guidance(code, {}, "reels_get_render_job"),
              );
        Object.assign(failure.details, context, { job });
        if (failure.code === "RENDER_JOB_NOT_FOUND")
          failure.details.next = ["reels status"];
        throw failure;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  if (job.state === "completed") return job;
  const failed = job.state === "failed";
  throw new CliError(
    failed ? "RENDER_FAILED" : "RENDER_CANCELLED",
    (failed && job.error) || `Render job ${job.state}.`,
    { jobId, job, ...(applied ? { writeOutcome: "applied" as const } : {}) },
  );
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
