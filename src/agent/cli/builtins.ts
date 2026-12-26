// The built-in commands and global flags `reels` routes, with the help topics
// and the lookups `reels tools` and unknown-command suggestions read.
import {
  warehouseCommand,
  warehouseHelp,
  warehouseUsage,
  warehouseWords,
  warehouseOptions,
} from "./offline/warehouse";
import { version } from "../../../package.json";
import { agentGuide, agentTopics } from "./agent-guide";
import {
  autopilotCommand,
  autopilotHelp,
  autopilotUsage,
  autopilotValueWords,
  autopilotWords,
} from "./offline/autopilot";
import {
  blogOutreachCommand,
  blogOutreachHelp,
  blogOutreachUsage,
  blogOutreachValueWords,
  blogOutreachWords,
} from "./offline/blog-outreach";
import {
  briefingDraftCommand,
  briefingDraftHelp,
  briefingDraftUsage,
  briefingDraftValueWords,
  briefingDraftWords,
} from "./offline/briefing-draft";
import {
  asText,
  callHelp,
  callUsage,
  exitCodeHelp,
  runCallCommand,
  runToolsCommand,
  toolsHelp,
  toolsOptions,
  toolsUsage,
} from "./call";
import { collectInstagram } from "./offline/collect-instagram";
import { prepareMedia } from "./offline/prepare-media";
import { workCopy } from "./offline/work-copy";
import { report } from "./offline/report";
import {
  defineCommand,
  type Builtin,
  type Scope,
  type Success,
} from "./command";
import {
  doctorHelp,
  doctorUsage,
  profileRoot,
  runDoctorCommand,
  runStatusCommand,
  statusHelp,
  statusOptions,
  statusUsage,
} from "./status";
import { storeCommand, storeHelp, storeUsage, storeWords } from "./offline/store";
import {
  completionHelp,
  completionShells,
  completionUsage,
  runCompletionCommand,
} from "./completion";
import {
  plainToolDetail,
  takePlain,
} from "./plain";
import { CliError } from "./outcome";
import { isToolGroup, toolGroupGuide, toolGroupIds } from "./tool-groups";
import {
  closest,
  resolveTool,
  toolNames,
  toolSlug,
} from "./tool-command";

export type { Scope, Success };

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

/** `reels help <topic>`: help that belongs to no command. `plain` asks for text. */
/** `args` are the words after the topic name, such as the id in `reels help agent <topic>`. */
export type HelpTopic = { name: string; run(plain: boolean, args: string[]): Success };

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
Copy:    reels prepare-media --list | reels prepare-media --help | reels work-copy --help
No app:  reels report | autopilot | blog-outreach | briefing-draft | store | warehouse | prepare-media | work-copy | collect-instagram-insights   (each: --help)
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
const toolsCommand = {
  name: "tools",
  usage: toolsUsage,
  help: toolsHelp,
  completions: () => ["--plain", ...optionWords(toolsOptions), ...toolSlugs()],
  run: (args, { scope }) =>
    runToolsCommand(args, scope, {
      builtinSummaries,
      builtinCommands,
      helpUsage,
    }),
} satisfies Builtin;
const callCommand = {
  name: "call",
  usage: callUsage,
  help: callHelp,
  completions: toolSlugs,
  run: (args, { io, scope }) =>
    runCallCommand(args, io, scope, builtinCommands),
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
 * A tool group's name opens the topic that covers it.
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
  const [word] = args;
  const topic =
    topics.find(({ id }) => id === word) ??
    topics.find(({ id }) => isToolGroup(word) && id === toolGroupGuide[word]);
  if (!topic)
    throw new CliError(
      "USAGE",
      `Unknown agent guide topic: ${word}. Topics: ${topics.map(({ id }) => id).join(", ")}.`,
      {
        didYouMean: closest(word, [...new Set([...topics.map(({ id }) => id), ...toolGroupIds])]),
        usage: agentHelpUsage,
      },
    );
  if (plain) return { data: null, raw: topic.guide };
  return {
    data: { topic: topic.id, title: topic.title, guide: topic.guide, name, version },
  };
}
const helpUsage = "reels help [--plain] [<topic|command|tool|group>]";
const helpCommand = {
  name: "help",
  completions: () => [
    "--plain",
    ...helpTopics.map(({ name }) => name),
    ...builtinCommands,
    ...toolSlugs(),
    ...toolGroupIds,
  ],
  /** A topic first, then a tool group's list; anything else is `<args> --help`. `--plain` is taken off first. */
  run: async (argv, { route }) => {
    const { plain, rest: args } = takePlain(argv, helpUsage);
    const topic = helpTopics.find(({ name }) => name === args[0]);
    if (topic) return topic.run(plain, args.slice(1));
    if (args.length === 1 && isToolGroup(args[0]))
      return route(["tools", "--group", args[0], ...(plain ? ["--plain"] : [])]);
    // People asking about one tool get the full detail of `reels tools --plain <tool>`.
    const tool = plain && args.length === 1 ? resolveTool(args[0]) : undefined;
    if (tool) return { data: null, raw: plainToolDetail(tool) };
    const result = await route(args.length ? [...args, "--help"] : ["--help"]);
    return asText(result, plain, helpUsage);
  },
} satisfies Builtin;

const completionCommand = {
  name: "completion",
  usage: completionUsage,
  help: completionHelp,
  completions: () => completionShells,
  run: (args, { scope }) =>
    runCompletionCommand(args, scope, version, builtins),
} satisfies Builtin;

/** Every built-in. The order of commands is the order of suggestions and of data.builtins. */
export const builtins: readonly Builtin[] = [
  helpFlag,
  versionFlag,
  statusCommand,
  doctorCommand,
  toolsCommand,
  callCommand,
  defineCommand(prepareMedia),
  defineCommand(workCopy),
  defineCommand(collectInstagram),
  autopilotBuiltin,
  blogOutreachBuiltin,
  briefingDraftBuiltin,
  defineCommand(report),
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

const builtinsByName = new Map(
  builtins.flatMap((entry) =>
    [entry.name, ...(entry.aliases ?? [])].map((name) => [name, entry]),
  ),
);

/** The built-in that owns this argv[0] word (a command name or an alias). */
export function builtinFor(name: string): Builtin | undefined {
  return builtinsByName.get(name);
}

