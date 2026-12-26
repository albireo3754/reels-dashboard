import { type ParseArgsOptionsConfig } from "node:util";
import { type ToolName } from "../tools";
import { agentRequestLimit } from "../../middleware/agent/agent-socket";
import { CliError } from "./outcome";
import {
  currentFlags,
  reservedOptions,
  toolCliOption,
  toolFlags,
  toolNames,
  toolOptionDocs,
  toolSlug,
  toolUsage,
  type ToolFlag,
} from "./tool-catalog";
import {
  onOrOff,
  parseArguments,
  parseJson,
  readInputFile,
  readStdin,
  tooLarge,
  type CliIO,
} from "./tool-input";

export {
  closest,
  currentFlags,
  didYouMean,
  effectMarks,
  firstIssue,
  issueSummary,
  maxWaitSeconds,
  propertyFlag,
  reservedOptions,
  resolveTool,
  showsOff,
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

/** Every option name that sets a schema field, and whether it is the one that turns the field off. */
const spellings = (name: ToolName) =>
  new Map(
    toolFlags(name).flatMap((flag) =>
      [flag.flag, ...(flag.aliases ?? []), ...(flag.off ? [flag.off] : [])].map(
        (word) => [word.slice(2), { flag, off: word === flag.off }] as const,
      ),
    ),
  );

export const toolArgOptions = (name: ToolName): ParseArgsOptionsConfig => ({
  ...Object.fromEntries(
    [...spellings(name)].map(([word, { flag }]) => [
      word,
      { type: flag.type === "boolean" ? ("boolean" as const) : ("string" as const) },
    ]),
  ),
  ...reservedOptions,
});

/** `written` is the flag or the lone value as the caller wrote it. */
type Given = { flag: ToolFlag; value: string | boolean; written: string };
/** The schema fields an argv sets, by whichever name, with the ones a tool does not take refused. */
function givenFlags(
  name: ToolName,
  tokens: ReturnType<typeof parseArguments>["tokens"],
  fail: (message: string) => CliError,
) {
  const words = spellings(name);
  const given: Given[] = [];
  const strays: string[] = [];
  let alone = toolFlags(name).find(({ positional }) => positional);
  let before: ToolFlag | undefined;
  for (const token of tokens) {
    const word = token.kind === "option" ? words.get(token.name) : undefined;
    if (token.kind === "option" && word)
      given.push({ flag: word.flag, value: word.off ? false : (token.value ?? true), written: `--${token.name}` });
    if (token.kind === "positional") {
      if (before?.off && /^(true|false)$/.test(token.value)) throw fail(onOrOff(before.flag));
      if (alone) given.push({ flag: alone, value: token.value, written: `'${token.value}'` });
      else strays.push(token.value);
      alone = undefined;
    }
    before = word?.flag;
  }
  if (strays.length) throw fail(strayMessage(name, strays[0], given));
  for (const [index, { flag }] of given.entries())
    if (given.findIndex((other) => other.flag.flag === flag.flag) !== index) {
      const written = given.filter((other) => other.flag.flag === flag.flag).map((other) => other.written);
      throw fail(`${flag.flag} was given more than once${new Set(written).size > 1 ? `: ${written.join(" and ")} mean the same flag` : ""}.`);
    }
  return given;
}

/** A word that belongs to no flag: the id of a tool that does not take it alone, or the rest of an unquoted value. */
function strayMessage(name: ToolName, word: string, given: Given[]) {
  if (given.some(({ flag, written }) => flag.positional && !written.startsWith("--")))
    return `Unexpected argument '${word}'. ${toolSlug(name)} reads one id per call.`;
  const id = toolFlags(name).find(
    ({ flag, aliases, required }) => required && (flag === "--id" || aliases?.includes("--id")),
  );
  const hint =
    id && !given.some(({ flag }) => flag.flag === id.flag)
      ? `Write the id as ${id.flag} ${shellArg(word)}.`
      : given.length
        ? "Quote a value that has spaces."
        : "A value goes after its flag.";
  return `Unexpected argument '${word}'. ${hint}`;
}

const jobTools = () => toolNames.filter((name) => toolCliOption(name).wait).map(toolSlug);

/** Parses a tool's arguments. Reads no input, so option errors never touch stdin. */
export function parseToolArgs(name: ToolName, args: string[]) {
  const usage = toolUsage(name);
  const fail = (message: string) => new CliError("USAGE", message, { usage });
  const { values, tokens } = parseArguments(args, toolArgOptions(name), usage, {
    allowPositionals: true,
    suggest: [
      ...currentFlags(name).flatMap(({ flag, off }) => (off ? [flag, off] : [flag])),
      ...toolOptionDocs(name).map(({ flag }) => flag),
      "--help",
    ].map((flag) => flag.slice(2)),
  });
  const given = givenFlags(name, tokens, fail);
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
  if (input !== undefined && inputFile !== undefined)
    throw fail("Use only one of --input and --input-file.");
  if ((input !== undefined || inputFile !== undefined) && given.length)
    throw fail(
      `--input and --input-file replace schema flags; remove ${given[0].written}.`,
    );
  const { imageField, wait: waitable } = toolCliOption(name);
  if (out !== undefined && !imageField)
    throw fail("--out only applies to tools that return an image.");
  if (out === undefined && imageField)
    throw fail("--out <path> is required: this tool returns an image.");
  if (wait && !waitable)
    throw fail(`--wait only applies to these tools: ${jobTools().join(", ")}.`);
  if (waitTimeout !== undefined && !wait)
    throw fail("--wait-timeout needs --wait.");
  return {
    given: given.map(({ flag, value }) => [flag, value] as const),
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

/** Text that is a path and not JSON was meant for the other option. */
function inputFileHint(text: string) {
  const file = text.trim().replace(/^@/, "");
  return /^[^\s{["][^\n]*$/.test(file) && (file.includes("/") || file.endsWith(".json"))
    ? { hint: `--input takes the JSON itself. For a file write --input-file ${shellArg(file)}` }
    : undefined;
}

/** A whole input given as JSON with `--input` or `--input-file`; undefined with neither. */
export async function readJsonInput(
  { input, inputFile }: { input?: string; inputFile?: string },
  io: CliIO,
): Promise<unknown> {
  if (input === "-") return parseJson(await readStdin(io), "stdin");
  if (input !== undefined) {
    if (Buffer.byteLength(input) > agentRequestLimit) throw tooLarge();
    return parseJson(input, "--input", inputFileHint(input));
  }
  if (inputFile !== undefined)
    return parseJson(
      await readInputFile(inputFile, "--input-file", io),
      inputFile,
    );
}

export async function readToolInput(
  parsed: ReturnType<typeof parseToolArgs>,
  io: CliIO,
): Promise<unknown> {
  if (parsed.input !== undefined || parsed.inputFile !== undefined)
    return readJsonInput(parsed, io);
  return Object.fromEntries(
    parsed.given.map(([flag, value]) => [
      flag.property,
      flagValue(flag, value),
    ]),
  );
}
