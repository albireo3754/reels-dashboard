import { type ParseArgsOptionsConfig } from "node:util";
import { type ToolName } from "../../features/agent-tools";
import { agentRequestLimit } from "../../shared/lib/agent-socket";
import { CliError } from "./outcome";
import {
  reservedOptions,
  toolCliOption,
  toolFlags,
  toolUsage,
  type ToolFlag,
} from "./tool-catalog";
import {
  parseJson,
  parseOptions,
  readInputFile,
  readStdin,
  tooLarge,
  type CliIO,
} from "./tool-input";

export {
  cliOptions,
  closest,
  didYouMean,
  issueSummary,
  maxWaitSeconds,
  propertyFlag,
  reservedOptions,
  resolveTool,
  toolCliOption,
  toolExample,
  toolFlags,
  toolNames,
  toolOptionDocs,
  toolSchema,
  toolSlug,
  toolUsage,
  type ToolFlag,
} from "./tool-catalog";
export {
  localPath,
  parseJson,
  parseOptions,
  readInputFile,
  readStdin,
  secondsOption,
  wantsHelp,
  type CliIO,
} from "./tool-input";

function flagValue(flag: ToolFlag, value: string | boolean) {
  if (typeof value === "boolean") return value;
  if (flag.type === "string") return value;
  if (flag.type === "number" || flag.type === "integer")
    return value.trim() ? Number(value) : NaN;
  return parseJson(value, flag.flag);
}

export const toolArgOptions = (name: ToolName): ParseArgsOptionsConfig => ({
  ...Object.fromEntries(
    toolFlags(name).map(({ flag, type }) => [
      flag.slice(2),
      { type: type === "boolean" ? ("boolean" as const) : ("string" as const) },
    ]),
  ),
  ...reservedOptions,
});

/** Parses a tool's arguments. Reads no input, so option errors never touch stdin. */
export function parseToolArgs(name: ToolName, args: string[]) {
  const flags = toolFlags(name);
  const usage = toolUsage(name);
  const values = parseOptions(args, toolArgOptions(name), usage) as Record<
    string,
    string | boolean | undefined
  >;
  const given = flags.filter(({ flag }) => values[flag.slice(2)] !== undefined);
  const {
    input,
    "input-file": inputFile,
    out,
    wait,
  } = values as {
    input?: string;
    "input-file"?: string;
    out?: string;
    wait?: boolean;
  };
  const waitTimeout = values["wait-timeout"] as string | undefined;
  const fail = (message: string) => new CliError("USAGE", message, { usage });
  if (input !== undefined && inputFile !== undefined)
    throw fail("Use only one of --input and --input-file.");
  if ((input !== undefined || inputFile !== undefined) && given.length)
    throw fail(
      `--input and --input-file replace schema flags; remove ${given[0].flag}.`,
    );
  const { imageField, wait: waitable } = toolCliOption(name);
  if (out !== undefined && !imageField)
    throw fail("--out only applies to tools that return an image.");
  if (out === undefined && imageField)
    throw fail("--out <path> is required: this tool returns an image.");
  if (wait && !waitable) throw fail("--wait only applies to render jobs.");
  if (waitTimeout !== undefined && !wait)
    throw fail("--wait-timeout needs --wait.");
  return {
    given: given.map((flag) => [flag, values[flag.flag.slice(2)]!] as const),
    input,
    inputFile,
    out,
    wait: wait === true,
    timeout: values.timeout as string | undefined,
    waitTimeout,
  };
}

/** One argv word quoted so a suggested command line can be pasted into a shell as is. */
export function shellArg(value: unknown) {
  const text = String(value);
  return /^[\w@%+=:,./-]+$/.test(text)
    ? text
    : `'${text.replaceAll("'", `'\\''`)}'`;
}

export async function readToolInput(
  parsed: ReturnType<typeof parseToolArgs>,
  io: CliIO,
): Promise<unknown> {
  if (parsed.input === "-") return parseJson(await readStdin(io), "stdin");
  if (parsed.input !== undefined) {
    if (Buffer.byteLength(parsed.input) > agentRequestLimit) throw tooLarge();
    return parseJson(parsed.input, "--input");
  }
  if (parsed.inputFile !== undefined)
    return parseJson(
      await readInputFile(parsed.inputFile, "--input-file", io),
      parsed.inputFile,
    );
  return Object.fromEntries(
    parsed.given.map(([flag, value]) => [
      flag.property,
      flagValue(flag, value),
    ]),
  );
}
