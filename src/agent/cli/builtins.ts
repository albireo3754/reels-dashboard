// The built-in commands and global flags `reels` routes, with the help topics
// and the lookups `reels tools` and unknown-command suggestions read.
import { version } from "../../../package.json";
import { agentGuide, agentTopics } from "./agent-guide";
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
import {
  defineCommand,
  type Builtin,
  type Scope,
  type Success,
} from "./command";
import {
  completionHelp,
  completionShells,
  completionUsage,
  runCompletionCommand,
} from "./completion";
import { autopilot } from "./offline/autopilot";
import { blogOutreach } from "./offline/blog-outreach";
import { briefingDraft } from "./offline/briefing-draft";
import { collectInstagram } from "./offline/collect-instagram";
import { prepareMedia } from "./offline/prepare-media";
import { report } from "./offline/report";
import { store } from "./offline/store";
import { warehouse } from "./offline/warehouse";
import { workCopy } from "./offline/work-copy";
import { CliError } from "./outcome";
import { takePlain } from "./plain";
import {
  doctorHelp,
  doctorUsage,
  runDoctorCommand,
  runStatusCommand,
  statusHelp,
  statusOptions,
  statusUsage,
} from "./status";
import {
  closest,
  toolNames,
  toolSlug,
} from "./tool-command";
import { isToolGroup, toolGroupGuide, toolGroupIds } from "./tool-groups";
import { workflow } from "./workflow-command";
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

/** The commands that have a record in command.ts. */
const recorded: readonly Builtin[] = [
  defineCommand(workflow),
  defineCommand(prepareMedia),
  defineCommand(workCopy),
  defineCommand(collectInstagram),
  defineCommand(autopilot),
  defineCommand(blogOutreach),
  defineCommand(briefingDraft),
  defineCommand(report),
  defineCommand(store),
  defineCommand(warehouse),
];
/** Commands that do their work with the app closed, one of them with less of it. */
export const offlineCommands = recorded.filter(({ needsApp }) => needsApp !== true).map(({ name }) => name);
const serverCommands = recorded.filter(({ needsApp }) => needsApp === true).map(({ name }) => name);

const globalHelp = `reels - Reels Dashboard agent CLI. stdout: one JSON document. Diagnostics: stderr.
Start:   reels status     (setup problems: reels doctor)
Agents:  reels help agent (core guide and topic list), then reels help agent <topic> for your job.
Tools:   reels tools --group <${toolGroupIds.join("|")}>
Detail:  reels tools update-project | reels help update-project   (text: --plain)
Find:    reels list-projects --view summary [--query <text>]     (.data.dashboard.projects[].id for content, .data.editorProjects[].id for editing)
Card:    reels get-content --project-id <id>     (.data.updatedAt is the revision)
Video:   reels get-project --project-id <id>     (.data.updatedAt is the revision)
Write:   reels update-project --project-id <id> --expected-updated-at <rev> --patch '{"cover":{"time":7.25}}'
Job:     reels start-render --project-id <id> --expected-updated-at <rev> --target video --output-path /abs/new.mov --wait
Any:     reels call <tool> --input - < input.json
No app:  reels ${offlineCommands.join(" | ")}   (each: --help)
Server:  reels ${serverCommands.join(" | ")}     (YAML production runs, on the server the app runs: --help)
Env:     REELS_USER_DATA selects the app profile.
Exit codes: reels help exit-codes. While writeOutcome is unknown, never retry a write; inspect state first.`;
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
  needsApp: false,
  effects: { readOnly: true },
  completions: () => optionWords(statusOptions),
  completionValues: () => valueWords(statusOptions),
  run: (args, { io, scope }) => runStatusCommand(args, io, scope),
} satisfies Builtin;
const doctorCommand = {
  name: "doctor",
  usage: doctorUsage,
  help: doctorHelp,
  summary: "Checks of runtime, profile, app, launcher and PATH.",
  needsApp: false,
  effects: { readOnly: true },
  completions: () => optionWords(statusOptions),
  completionValues: () => valueWords(statusOptions),
  run: (args, { io, scope }) => runDoctorCommand(args, io, scope),
} satisfies Builtin;
const toolsCommand = {
  name: "tools",
  usage: toolsUsage,
  help: toolsHelp,
  summary: "Every tool and command, one group's tools, or one tool's schema and flags.",
  needsApp: false,
  aboutCli: true,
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
  summary: "Any tool by its full name or slug.",
  needsApp: true,
  aboutCli: true,
  completions: toolSlugs,
  run: (args, { io, scope }) =>
    runCallCommand(args, io, scope, builtinCommands),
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
  usage: helpUsage,
  summary: "Help on a command, a tool or a group, the agent guide, and the exit codes.",
  needsApp: false,
  aboutCli: true,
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
    const result = await route(args.length ? [...args, "--help"] : ["--help"]);
    return asText(result, plain, helpUsage);
  },
} satisfies Builtin;

const completionCommand = {
  name: "completion",
  usage: completionUsage,
  help: completionHelp,
  summary: "A shell completion script, as text. It installs nothing.",
  needsApp: false,
  aboutCli: true,
  completions: () => completionShells,
  run: (args, { scope }) =>
    runCompletionCommand(args, scope, version, builtins),
} satisfies Builtin;

/**
 * Every built-in. The order of commands is the order of suggestions and of data.builtins. A command
 * that is no tool is a record (see command.ts), in offline/ when it works without the app.
 */
export const builtins: readonly Builtin[] = [
  helpFlag,
  versionFlag,
  statusCommand,
  doctorCommand,
  toolsCommand,
  callCommand,
  ...recorded,
  helpCommand,
  completionCommand,
];
/** Command words: never tool names, and offered when a name is mistyped. */
export const builtinCommands = builtins
  .map(({ name }) => name)
  .filter((name) => !name.startsWith("-"));
export const builtinSummaries = builtins.flatMap(({ name, summary, needsApp, aboutCli, effects, actions }) =>
  summary && !aboutCli
    ? [{ command: `reels ${name}`, summary, needsApp, ...effects, ...(actions ? { actions } : {}) }]
    : [],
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

