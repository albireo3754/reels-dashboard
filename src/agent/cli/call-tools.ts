// The `reels tools` command: every tool, its schema and flags, or one tool's help.
import {
  agentGuidance,
  annotationsOf,
  toolDefinitions,
  type ToolName,
} from "../tools";
import type { CallScope, CallSuccess } from "./call";
import type { Builtin, EffectSummary } from "./command";
import { CliError } from "./outcome";
import { plainToolList, takePlain } from "./plain";
import {
  closest,
  didYouMean,
  parseOptions,
  resolveTool,
  toolExample,
  toolFlags,
  toolNames,
  toolOptionDocs,
  toolSchema,
  toolSlug,
  wantsHelp,
} from "./tool-command";
import {
  groupList,
  isToolGroup,
  toolGroupIds,
  toolGroupOf,
  toolGroups,
  type ToolGroup,
} from "./tool-groups";
import { toolPage } from "./tool-help";

export type BuiltinSummary = {
  command: string;
  summary: string;
  needsApp?: boolean | "partial";
  actions?: Builtin["actions"];
} & Partial<EffectSummary>;

const showHelp = (text: string): CallSuccess => ({ data: { help: text } });

export const toolsUsage = "reels tools [<name|slug> | --group <id>]";
export const toolsOptions = { group: { type: "string" } } as const;
export const toolsHelp = `Usage: ${toolsUsage}
Lists every tool and built-in command, or prints one tool's input schema and flags.
needsApp: false works with the app closed; partial does more with it open; true needs what the app runs.
Marks: readOnly only reads; destructive replaces or removes what was there; openWorld reaches outside this Mac. A mark is not permission to call the tool.
--group <id>  Only the tools in one domain group, without the rest of the list. Groups: ${toolGroupIds.join(", ")}.
--plain       Text for people instead of JSON; failures stay JSON. Also: reels help --plain [<name>].
Example: reels tools start-render
Example: reels tools --group render`;

const toolEntry = (name: ToolName) => ({
  name,
  command: `reels ${toolSlug(name)}`,
  readOnly: toolDefinitions[name].readOnly,
  ...annotationsOf(name),
  summary: toolDefinitions[name].summary,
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
    // Refuses the first option it does not know, with the near one.
    parseOptions(args.filter((arg) => arg.startsWith("-")), toolsOptions, toolsUsage);
    if (args.length > 1)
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
  if (group !== undefined && isToolGroup(group)) return group;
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
    const list = { count: names.length, tools: names.map(toolEntry) };
    // Who asks for one group has the rest already, or can ask for it.
    if (group) return { data: { group, ...list } };
    return {
      data: {
        guidance: agentGuidance,
        builtins: context.builtinSummaries,
        ...list,
        groups: groupSummaries,
      },
    };
  }
  const name = requireTool(args[0], context.builtinCommands);
  if (plain) return { data: null, raw: toolPage(name) };
  return {
    data: {
      name,
      command: `reels ${toolSlug(name)}`,
      readOnly: toolDefinitions[name].readOnly,
      ...annotationsOf(name),
      description: toolDefinitions[name].description,
      inputSchema: toolSchema(name),
      flags: toolFlags(name),
      cliOptions: toolOptionDocs(name),
      example: toolExample(name),
      group: toolGroupOf[name],
    },
  };
}

export function requireTool(value: string, builtinCommands: readonly string[]) {
  const name = resolveTool(value);
  if (name) return name;
  if (builtinCommands.includes(value))
    throw new CliError("UNKNOWN_TOOL", `${value} is a command, not a tool.`, {
      next: [`reels help ${value}`],
    });
  throw new CliError("UNKNOWN_TOOL", `Unknown tool: ${value}`, {
    didYouMean: didYouMean(value, [...builtinCommands]),
    next: [isToolGroup(value) ? groupList(value) : "reels tools"],
  });
}
