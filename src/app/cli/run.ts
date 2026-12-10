import {
  warehouseCommand,
  warehouseHelp,
  warehouseUsage,
  warehouseWords,
  warehouseOptions,
} from "./warehouse";
import { InstagramInsightsStore, instagramFailure } from "../../shared/lib/instagram-insights-store";
import { instagramCollectionSource } from "../../shared/instagram-insights";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  agentGuidance,
  toolDefinitions,
  type ToolName,
} from "../../features/agent-tools";
import { callAgent } from "../../shared/lib/agent-socket";
import type { RenderJob } from "../../shared/editor";
import { errorMessage } from "../../shared/lib/errors";
import { version } from "../../../package.json";
import { agentGuide, agentTopics } from "./agent-guide";
import {
  autopilotCommand,
  autopilotHelp,
  autopilotUsage,
  autopilotValueWords,
  autopilotWords,
} from "./autopilot";
import {
  blogOutreachCommand,
  blogOutreachHelp,
  blogOutreachUsage,
  blogOutreachValueWords,
  blogOutreachWords,
} from "./blog-outreach";
import {
  briefingDraftCommand,
  briefingDraftHelp,
  briefingDraftUsage,
  briefingDraftValueWords,
  briefingDraftWords,
} from "./briefing-draft";
import {
  prepareMediaHelp,
  prepareMediaOptions,
  prepareMediaUsage,
  runPrepareMediaCommand,
} from "./prepare-media";
import { reportCommand, reportHelp, reportOptions, reportUsage } from "./report";
import {
  doctorHelp,
  doctorUsage,
  maxCallSeconds,
  openApp,
  profileRoot,
  runDoctorCommand,
  runStatusCommand,
  statusHelp,
  statusOptions,
  statusUsage,
} from "./status";
import { storeCommand, storeHelp, storeUsage, storeWords } from "./store";
import {
  completionScript,
  completionShells,
  type CompletionShell,
} from "./completion";
import { checkOutputPath, saveImage } from "./image-output";
import {
  plainExitCodes,
  plainToolDetail,
  plainToolList,
  takePlain,
} from "./plain";
import {
  agentFailure,
  CliError,
  exitCodeMeanings,
  exitCodes,
  failureDocument,
  serialize,
  type ErrorDetails,
  type Guidance,
} from "./outcome";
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

type JobWait = ErrorDetails & { jobId: string; job: RenderJob };
/** What the command is doing now, which decides how a failure or a signal reads. */
type Scope = {
  /** Aborted by SIGHUP, SIGINT or SIGTERM. */
  signal: AbortSignal;
  settle?: Promise<unknown>;
  tool?: ToolName;
  readOnly?: boolean;
  /** Set once work may have reached the app or the disk: how an interruption reads from then on. */
  inFlight?: ErrorDetails;
  /** Set once a render job is known. */
  wait?: JobWait;
};
/**
 * `raw` replaces the JSON document with text for people. Only the opt-in text
 * forms set it (`help --plain`, `tools --plain`, `completion`); failures are
 * always JSON.
 */
type Success = {
  tool?: ToolName;
  data: unknown;
  raw?: string;
  /** A child process already wrote this command's stdout (`blog-outreach`): print nothing, exit with this. */
  exitCode?: number;
};

const shellArg = (value: unknown) => {
  const text = String(value);
  return /^[\w@%+=:,./-]+$/.test(text)
    ? text
    : `'${text.replaceAll("'", `'\\''`)}'`;
};

const showHelp = (text: string): Success => ({ data: { help: text } });

/** Words for `reels completion`: a command's own options, plus --help. */
const optionWords = (options: object) => [
  ...Object.keys(options).map((name) => `--${name}`),
  "--help",
];
/** Options that take a value: after one, completion offers file names, not flags. */
const valueWords = (options: Record<string, { type: string }>) =>
  Object.entries(options)
    .filter(([, { type }]) => type !== "boolean")
    .map(([name]) => `--${name}`);
const toolSlugs = () => toolNames.map(toolSlug);

type Input = Record<string, any>;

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
  if (code === "JOB_NOT_FOUND" || code === "COPY_NOT_FOUND") return { next: ["reels get-app-state"] };
  if (code === "RENDER_JOB_NOT_FOUND") return { next: ["reels status"] };
  if (code === "APP_OFFLINE") return { next: ["reels status"], hint: openApp };
  if (code === "UNKNOWN_TOOL")
    return {
      hint: "Rebuild and restart Reels Dashboard; the running app predates this tool.",
    };
  return {};
}

/** A relative REELS_USER_DATA needs the working folder, which may be gone. */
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
  const usage = toolsCommand.usage;
  if (!args.some(isGroupFlag)) {
    if (args.length > 1 || args[0]?.startsWith("-"))
      throw new CliError("USAGE", "tools takes at most one tool name.", {
        usage,
      });
    return undefined;
  }
  if (args.some((arg, i) => !arg.startsWith("-") && args[i - 1] !== "--group"))
    throw new CliError(
      "USAGE",
      "--group filters the tool list; it does not take a tool name.",
      { usage },
    );
  const { group } = parseOptions(args, toolsOptions, usage);
  if (group !== undefined && Object.hasOwn(toolGroups, group))
    return group as ToolGroup;
  throw new CliError(
    "USAGE",
    `Unknown group: ${group}. Groups: ${toolGroupIds.join(", ")}.`,
    { didYouMean: closest(group ?? "", toolGroupIds), usage },
  );
}

function tools(argv: string[], scope: Scope): Success {
  scope.readOnly = true;
  const { plain, rest: args } = takePlain(argv, toolsCommand.usage);
  if (wantsHelp(args)) return asText(showHelp(toolsCommand.help), plain);
  const group = groupFilter(args);
  if (!args.length || group) {
    const names = group
      ? toolNames.filter((name) => toolGroupOf[name] === group)
      : toolNames;
    if (plain)
      return {
        data: null,
        raw: plainToolList(names.map(toolEntry), builtinSummaries, group),
      };
    return {
      data: {
        guidance: agentGuidance,
        builtins: builtinSummaries,
        count: names.length,
        tools: names.map(toolEntry),
        groups: groupSummaries,
        ...(group ? { group } : {}),
      },
    };
  }
  const name = requireTool(args[0]);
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

function requireTool(value: string) {
  const name = resolveTool(value);
  if (name) return name;
  if (builtinCommands.includes(value))
    throw new CliError("UNKNOWN_TOOL", `${value} is a command, not a tool.`, {
      next: [`reels help ${value}`],
    });
  throw new CliError("UNKNOWN_TOOL", `Unknown tool: ${value}`, {
    didYouMean: didYouMean(value, builtinCommands),
    next: ["reels tools"],
  });
}

function toolHelp(name: ToolName) {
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
  copyId: { next: ["reels get-app-state"], hint: "Use a copyId from icloudDownloads.copies." },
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

async function runTool(
  name: ToolName,
  args: string[],
  io: CliIO,
  scope: Scope,
): Promise<Success> {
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
  scope: Scope;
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

function exitCodeHelp(plain: boolean): Success {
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

async function call(args: string[], io: CliIO, scope: Scope): Promise<Success> {
  if (args[0] === undefined || args[0].startsWith("-")) {
    if (wantsHelp(args)) return showHelp(callCommand.help);
    throw new CliError("USAGE", "call needs a tool name.", {
      usage: callCommand.usage,
    });
  }
  return runTool(requireTool(args[0]), args.slice(1), io, scope);
}

/** What a built-in gets from the router besides its arguments. */
type BuiltinContext = {
  io: CliIO;
  scope: Scope;
  /** Dispatches another argv, as `help <name>` does. */
  route(argv: string[]): Promise<Success>;
};
/**
 * A built-in command or global flag. To add one, define an entry and list it in
 * `builtins`: the router, `reels tools` and the unknown-name suggestions all read it.
 */
type Builtin = {
  /** argv[0]. A name starting with `-` is a global flag, not a command word. */
  name: string;
  /** Other argv[0] spellings that run this entry. */
  aliases?: readonly string[];
  /** Attached to its usage errors. */
  usage?: string;
  /** What `reels help <name>` and `--help` print, ending in an example. */
  help?: string;
  /** Set on commands that do work; `reels tools` lists them in data.builtins. */
  summary?: string;
  /** Words `reels completion` offers after this command. */
  completions?: () => readonly string[];
  /** Its options that take a value, for `reels completion`. */
  completionValues?: () => readonly string[];
  run(args: string[], context: BuiltinContext): Promise<Success> | Success;
};
/** `reels help <topic>`: help that belongs to no command. `plain` asks for text. */
/** `args` are the words after the topic name, such as the id in `reels help agent <topic>`. */
type HelpTopic = { name: string; run(plain: boolean, args: string[]): Success };

/** The help text of a result, as text for people when asked for. */
function asText(result: Success, plain: boolean): Success {
  if (!plain) return result;
  const help = (result.data as { help?: unknown } | null)?.help;
  if (typeof help === "string") return { data: null, raw: help };
  throw new CliError("USAGE", "--plain only applies to help text.", {
    usage: helpUsage,
  });
}

const globalHelp = `reels - Reels Dashboard agent CLI. stdout: one JSON document. Diagnostics: stderr.
Start:   reels status     (setup problems: reels doctor)
Find:    reels tools | reels tools update-project | reels help update-project   (text: --plain)
List:    reels list-projects     (.data.editorProjects[].id for editing, .data.dashboard.projects[].id for content)
Read:    reels get-project --project-id <id>     (.data.updatedAt is the revision)
Edit:    reels update-project --project-id <id> --expected-updated-at <rev> --patch '{"cover":{"time":7.25}}'
Preview: reels preview-frame --project-id <id> --expected-updated-at <rev> --kind cover --out cover.png
Render:  reels start-render --project-id <id> --expected-updated-at <rev> --target video --output-path /abs/new.mov --wait
Resume:  reels get-render-job --job-id <id> --wait
Any:     reels call <tool> --input - < input.json
Copy:    reels prepare-media --list | reels prepare-media --help
No app:  reels report | autopilot | blog-outreach | briefing-draft | store | collect-instagram-insights   (each: --help)
Env:     REELS_USER_DATA selects the app profile.
Exit codes: reels help exit-codes. While writeOutcome is unknown, never retry a write; inspect state first.
Agents: reels help agent (core guide and topic list), then reels help agent <topic> for your job.`;
const helpFlag = {
  name: "--help",
  aliases: ["-h"],
  help: globalHelp,
  run: () => showHelp(globalHelp),
} satisfies Builtin;
const versionFlag = {
  name: "--version",
  run: () => ({ data: { version } }),
} satisfies Builtin;
const statusCommand = {
  name: "status",
  usage: statusUsage,
  help: statusHelp,
  summary: "Whether the app can be called.",
  completions: () => optionWords(statusOptions),
  completionValues: () => valueWords(statusOptions),
  run: (args, { io, scope }) => runStatusCommand(args, io, scope),
} satisfies Builtin;
const doctorCommand = {
  name: "doctor",
  usage: doctorUsage,
  help: doctorHelp,
  summary: "Read-only checks of runtime, profile, app, launcher and PATH.",
  completions: () => optionWords(statusOptions),
  completionValues: () => valueWords(statusOptions),
  run: (args, { io, scope }) => runDoctorCommand(args, io, scope),
} satisfies Builtin;
const toolsUsage = "reels tools [<name|slug> | --group <id>]";
const toolsOptions = { group: { type: "string" } } as const;
const toolsCommand = {
  name: "tools",
  usage: toolsUsage,
  help: `Usage: ${toolsUsage}
Lists every tool and built-in command, or prints one tool's input schema and flags.
--group <id>  Only the tools in one domain group. Groups: ${toolGroupIds.join(", ")}.
--plain       Text for people instead of JSON; failures stay JSON. Also: reels help --plain [<name>].
Example: reels tools start-render
Example: reels tools --group render`,
  completions: () => ["--plain", ...optionWords(toolsOptions), ...toolSlugs()],
  run: (args, { scope }) => tools(args, scope),
} satisfies Builtin;
const callUsage =
  "reels call <name|slug> [--input <json|-> | --input-file <path> | schema flags]";
const callCommand = {
  name: "call",
  usage: callUsage,
  help: `Usage: ${callUsage}
Calls any tool. List them with: reels tools
Example: reels call reels_get_project --input '{"projectId":"<uuid>"}'
Example: reels call reels_update_project --input - < input.json`,
  completions: toolSlugs,
  run: (args, { io, scope }) => call(args, io, scope),
} satisfies Builtin;
const prepareMediaCommand = {
  name: "prepare-media",
  usage: prepareMediaUsage,
  help: prepareMediaHelp,
  summary: "Copy registered media to a new folder. Works without the app.",
  completions: () => optionWords(prepareMediaOptions),
  completionValues: () => valueWords(prepareMediaOptions),
  run: (args, { io, scope }) => runPrepareMediaCommand(args, io, scope),
} satisfies Builtin;
const collectInstagramOptions = { source: { type: "string" } } as const;
const collectInstagramCommand = {
  name: "collect-instagram-insights",
  usage: "reels collect-instagram-insights [--source manual|scheduled]",
  help: `Usage: reels collect-instagram-insights [--source manual|scheduled]
Collects once directly into the app's private profile, even when the app is closed.
Waits for completion. Nonzero exit on failure; no retries. Default source: manual.
REELS_USER_DATA selects the same profile as the app. Never pass a token here.
Example: reels collect-instagram-insights --source scheduled`,
  summary: "Collect private Instagram insights once without the app; wait for completion.",
  completions: () => optionWords(collectInstagramOptions),
  completionValues: () => valueWords(collectInstagramOptions),
  run: async (args, { io, scope }): Promise<Success> => {
    if (wantsHelp(args, collectInstagramOptions)) return showHelp(collectInstagramCommand.help);
    const options = parseOptions(args, collectInstagramOptions, collectInstagramCommand.usage);
    const checked = instagramCollectionSource.safeParse(options.source ?? "manual");
    if (!checked.success) throw new CliError("USAGE", "--source must be manual or scheduled.");
    scope.readOnly = false;
    if (io.env.REELS_DEMO === "1")
      throw new CliError("UNSUPPORTED", "Demo mode cannot collect private Instagram insights.", { writeOutcome: "not_applied", retry: "no" });
    const root = profileRoot(io);
    scope.inFlight = { retry: "no", writeOutcome: "not_applied" };
    try {
      const pending = new InstagramInsightsStore(root).refresh(checked.data, scope.signal, (writeOutcome) => {
        scope.inFlight = {
          writeOutcome, retry: "inspect_first",
          next: ["reels get-instagram-insights"],
          hint: "같은 REELS_USER_DATA 프로필의 앱을 연 뒤 수집 기록을 확인해주세요. 확인 전에는 수집을 반복하지 마세요.",
        };
      });
      scope.settle = pending;
      const state = await pending;
      const snapshot = state.snapshot!;
      return { data: { snapshotId: snapshot.id, collectedAt: snapshot.collectedAt,
        completedAt: snapshot.completedAt, source: snapshot.source,
        count: snapshot.media.length, tokenHealth: snapshot.tokenHealth } };
    } catch (error) {
      const failure = instagramFailure(error);
      throw new CliError(failure.code, failure.message, {
        ...scope.inFlight,
        ...(failure.code === "INSTAGRAM_AUTH" ? { hint: "Codex에 Instagram 조회 토큰 갱신을 요청하세요. 기존 비공개 토큰 파일을 교체하거나 앱의 계정 연결에서 새 파일을 선택할 수 있어요. 토큰 값을 명령이나 채팅에 붙여 넣지 마세요." } : {}),
        ...(failure.code === "INSTAGRAM_BUSY" ? { retry: "wait" as const, hint: "진행 중인 수집이 끝날 때까지 기다리세요. 비정상 종료 뒤에는 같은 프로필의 instagram-collection.lock에 기록된 pid가 종료됐고 수집이 없는지 확인한 뒤에만 잠금을 수동 제거하세요. 자동 재시도하지 않습니다." } : {}),
      });
    }
  },
} satisfies Builtin;
const autopilotBuiltin = {
  name: "autopilot",
  usage: autopilotUsage,
  help: autopilotHelp,
  summary:
    "After-work queue: status, tick with at most 3 automatic reservations, manual runs, one item for today. Works without the app.",
  completions: autopilotWords,
  completionValues: autopilotValueWords,
  run: (args, { io, scope }) =>
    autopilotCommand(
      args,
      { root: profileRoot(io), env: io.env, script: io.script, interactive: Boolean(io.stdin().isTTY) && Boolean(process.stdout.isTTY) },
      scope,
    ),
} satisfies Builtin;
const blogOutreachBuiltin = {
  name: "blog-outreach",
  usage: blogOutreachUsage,
  help: blogOutreachHelp,
  summary:
    "Blog neighbor outreach (SQLite via bun): records, plus the scheduled start/vote run. Works without the app.",
  completions: blogOutreachWords,
  completionValues: blogOutreachValueWords,
  run: async (args, { io, scope }): Promise<Success> => {
    const result = await blogOutreachCommand(args, {
      env: io.env,
      script: io.script,
      execPath: process.execPath,
      execArgv: process.execArgv,
    }, scope);
    return "exitCode" in result ? { data: null, exitCode: result.exitCode } : result;
  },
} satisfies Builtin;
const briefingDraftBuiltin = {
  name: "briefing-draft",
  usage: briefingDraftUsage,
  help: briefingDraftHelp,
  summary:
    "Upload one card's web draft (video, cover, copy) to the mobile briefing site so it plays in the card's page, and link the files to that card. The upload works without the app.",
  completions: briefingDraftWords,
  completionValues: briefingDraftValueWords,
  run: (args, { io, scope }) =>
    briefingDraftCommand(args, { io, root: profileRoot(io) }, scope),
} satisfies Builtin;
const reportBuiltin = {
  name: "report",
  usage: reportUsage,
  help: reportHelp,
  summary:
    "Write the current progress as one HTML file to share with people and sessions. Works without the app.",
  completions: () => optionWords(reportOptions),
  completionValues: () => valueWords(reportOptions),
  run: (args, { io, scope }) => {
    // It writes only its own report file, never app state; rerunning replaces that file.
    scope.readOnly = true;
    return reportCommand(args, { root: profileRoot(io), io });
  },
} satisfies Builtin;
const warehouseBuiltin = {
  name: "warehouse",
  usage: warehouseUsage,
  help: warehouseHelp,
  summary:
    "Private analytics warehouse: sync, status, schema, bounded query/search and durable reference ingest. No app required.",
  completions: () => warehouseWords,
  completionValues: () => valueWords(warehouseOptions),
  run: (args, { io, scope }) =>
    warehouseCommand(args, { root: profileRoot(io), io }, scope),
} satisfies Builtin;
const storeBuiltin = {
  name: "store",
  usage: storeUsage,
  help: storeHelp,
  summary:
    "Unified store: migrate dashboard.json and workflow records into reels.sqlite (dry-run, apply, verify), status, link-run. Works without the app.",
  completions: () => storeWords,
  run: (args, { io, scope }) => storeCommand(args, { root: profileRoot(io), io }, scope),
} satisfies Builtin;
export const helpTopics: readonly HelpTopic[] = [
  { name: "exit-codes", run: exitCodeHelp },
  { name: "agent", run: agentHelp },
];
const agentHelpUsage = "reels help agent [<topic>]";

/**
 * `reels help agent`: the core guide and the list of topic guides; `reels help agent
 * <topic>`: the guide for one job. Both are the Markdown text as it is under --plain.
 */
function agentHelp(plain: boolean, args: string[]): Success {
  const { guide, name } = agentGuide();
  const topics = agentTopics();
  if (args.length > 1)
    throw new CliError("USAGE", "reels help agent takes at most one topic.", {
      usage: agentHelpUsage,
    });
  if (args.length === 0) {
    if (plain) return { data: null, raw: guide };
    return {
      data: {
        guide,
        name,
        version,
        topics: topics.map(({ id, title, summary }) => ({
          id,
          title,
          summary,
          command: `reels help agent ${id}`,
        })),
      },
    };
  }
  const topic = topics.find(({ id }) => id === args[0]);
  if (!topic)
    throw new CliError(
      "USAGE",
      `Unknown agent guide topic: ${args[0]}. Topics: ${topics.map(({ id }) => id).join(", ")}.`,
      {
        didYouMean: closest(args[0], topics.map(({ id }) => id)),
        usage: agentHelpUsage,
      },
    );
  if (plain) return { data: null, raw: topic.guide };
  return {
    data: { topic: topic.id, title: topic.title, guide: topic.guide, name, version },
  };
}
const helpUsage = "reels help [--plain] [<topic|command|tool>]";
const helpCommand = {
  name: "help",
  completions: () => [
    "--plain",
    ...helpTopics.map(({ name }) => name),
    ...builtinCommands,
    ...toolSlugs(),
  ],
  /** A topic first; anything else is `<args> --help`. `--plain` is taken off first. */
  run: async (argv, { route }) => {
    const { plain, rest: args } = takePlain(argv, helpUsage);
    const topic = helpTopics.find(({ name }) => name === args[0]);
    if (topic) return topic.run(plain, args.slice(1));
    // People asking about one tool get the full detail of `reels tools --plain <tool>`.
    const tool = plain && args.length === 1 ? resolveTool(args[0]) : undefined;
    if (tool) return { data: null, raw: plainToolDetail(tool) };
    const result = await route(args.length ? [...args, "--help"] : ["--help"]);
    return asText(result, plain);
  },
} satisfies Builtin;

const completionUsage = "reels completion <bash|zsh|fish>";
const completionCommand = {
  name: "completion",
  usage: completionUsage,
  help: `Usage: ${completionUsage}
Prints a shell completion script as text, not JSON. It installs nothing.
The script lists this version's commands and flags: re-run it after updating the app.
Example: reels completion zsh > ~/.zfunc/_reels
Example: eval "$(reels completion bash)"`,
  completions: () => completionShells,
  run: (args, { scope }) => completion(args, scope),
} satisfies Builtin;

/** Every built-in. The order of commands is the order of suggestions and of data.builtins. */
export const builtins: readonly Builtin[] = [
  helpFlag,
  versionFlag,
  statusCommand,
  doctorCommand,
  toolsCommand,
  callCommand,
  prepareMediaCommand,
  collectInstagramCommand,
  autopilotBuiltin,
  blogOutreachBuiltin,
  briefingDraftBuiltin,
  reportBuiltin,
  storeBuiltin,
  warehouseBuiltin,
  helpCommand,
  completionCommand,
];
/** Command words: never tool names, and offered when a name is mistyped. */
export const builtinCommands = builtins
  .map(({ name }) => name)
  .filter((name) => !name.startsWith("-"));
const builtinSummaries = builtins.flatMap(({ name, summary }) =>
  summary ? [{ command: `reels ${name}`, summary }] : [],
);
/** Read from the built-in table and the tool definitions each time, so it matches this version. */
function completionSpec() {
  return {
    version,
    first: [
      ...builtinCommands,
      ...toolSlugs(),
      ...builtins.flatMap(({ name }) => (name.startsWith("-") ? [name] : [])),
    ],
    commands: [
      ...builtins.flatMap(({ name, completions, completionValues }) =>
        completions && !name.startsWith("-")
          ? [
              {
                names: [name],
                words: completions(),
                values: completionValues?.() ?? [],
              },
            ]
          : [],
      ),
      ...toolNames.map((name) => ({
        names: [toolSlug(name), name],
        words: [
          ...toolFlags(name).map(({ flag }) => flag),
          ...toolOptionDocs(name).map(({ flag }) => flag),
          "--help",
        ],
        values: [
          ...toolFlags(name)
            .filter(({ type }) => type !== "boolean")
            .map(({ flag }) => flag),
          ...toolOptionDocs(name).flatMap(({ flag, value }) =>
            value ? [flag] : [],
          ),
        ],
      })),
    ],
    groups: toolGroupIds,
  };
}

function completion(args: string[], scope: Scope): Success {
  scope.readOnly = true;
  if (wantsHelp(args)) return showHelp(completionCommand.help);
  const [shell, ...extra] = args;
  const usage = completionCommand.usage;
  if (shell === undefined || shell.startsWith("-"))
    throw new CliError(
      "USAGE",
      shell === undefined
        ? `completion needs a shell: ${completionShells.join(", ")}.`
        : `Unknown option '${shell}'`,
      { didYouMean: [...completionShells], usage },
    );
  if (!(completionShells as readonly string[]).includes(shell)) {
    const near = closest(shell, completionShells);
    throw new CliError(
      "USAGE",
      `Unknown shell: ${shell}. Shells: ${completionShells.join(", ")}.`,
      { didYouMean: near.length ? near : [...completionShells], usage },
    );
  }
  if (extra.length)
    throw new CliError("USAGE", "completion takes one shell.", { usage });
  return {
    data: null,
    raw: completionScript(shell as CompletionShell, completionSpec()),
  };
}

const builtinsByName = new Map(
  builtins.flatMap((entry) =>
    [entry.name, ...(entry.aliases ?? [])].map((name) => [name, entry]),
  ),
);

async function route(
  argv: string[],
  io: CliIO,
  scope: Scope,
): Promise<Success> {
  const [command, ...rest] = argv;
  if (command === undefined)
    throw new CliError("USAGE", "Missing command.", { usage: "reels --help" });
  const builtin = builtinsByName.get(command);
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
    const { tool, data, raw, exitCode } = await Promise.race([
      route(argv, io, scope),
      signals.raised,
    ]);
    signals.stop();
    if (exitCode !== undefined) return exitCode;
    // Text for people goes through the same writer, so a failed write still exits 11.
    if (raw !== undefined) io.stdout(raw.endsWith("\n") ? raw : raw + "\n");
    else write({ ok: true, ...(tool ? { tool } : {}), data });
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
