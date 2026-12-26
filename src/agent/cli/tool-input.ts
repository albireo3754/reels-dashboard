import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { agentRequestLimit } from "../../middleware/agent/agent-socket";
import { errorMessage } from "../../shared/lib/errors";
import { CliError } from "./outcome";
import { closestFlags, reservedOptions } from "./tool-catalog";

export type CliIO = {
  stdin(): NodeJS.ReadableStream & { isTTY?: boolean };
  stdout(text: string): void;
  stderr(text: string): void;
  env: NodeJS.ProcessEnv;
  /** Throws when the working folder is gone; only relative paths need it. */
  cwd(): string;
  pollMs?: number;
  /** The bundle this process runs (process.argv[1]); `reels doctor` compares it with the launcher's. */
  script?: string;
  /** Defaults to process.versions; injected by tests of `reels doctor`. */
  versions?: { node: string; electron?: string };
};

/**
 * True when `--help` or `-h` stands as an option. As the value of another option it
 * stays a value, so strict parsing reports it instead of a write quietly not running.
 */
export function wantsHelp(
  args: string[],
  options: ParseArgsOptionsConfig = {},
) {
  const { tokens } = parseArgs({
    args,
    options: { ...options, help: reservedOptions.help },
    strict: false,
    tokens: true,
  });
  return tokens.some(
    (token) => token.kind === "option" && token.name === "help",
  );
}

/**
 * `parseArgs` in strict mode, plus the duplicate check it does not do itself. `suggest` holds the names to offer for
 * an unknown option, when some of `options` are not to be advertised.
 */
export function parseArguments<T extends ParseArgsOptionsConfig>(
  args: string[],
  options: T,
  usage: string,
  {
    allowPositionals,
    suggest = Object.keys(options),
  }: { allowPositionals: boolean; suggest?: readonly string[] },
) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options,
      strict: true,
      tokens: true,
      allowPositionals,
    });
  } catch (error) {
    const unknown = /^Unknown option '(--[^']+)'/.exec(errorMessage(error))?.[1];
    throw new CliError("USAGE", usageMessage(error, args, options), {
      ...(unknown ? { didYouMean: closestFlags(unknown, suggest) } : {}),
      usage,
    });
  }
  const seen = new Set<string>();
  for (const token of parsed.tokens)
    if (token.kind === "option") {
      if (seen.has(token.name) && !options[token.name]?.multiple)
        throw new CliError(
          "USAGE",
          `--${token.name} was given more than once.`,
          { usage },
        );
      seen.add(token.name);
    }
  return parsed;
}

/** The options of a command that takes no other arguments. */
export const parseOptions = <T extends ParseArgsOptionsConfig>(
  args: string[],
  options: T,
  usage: string,
) => parseArguments(args, options, usage, { allowPositionals: false }).values;

/** A boolean takes no value, so the answer to one is the two flags that say the same. */
export const onOrOff = (flag: string) =>
  `${flag} takes no value. Write ${flag} to turn it on or ${flag.replace("--", "--no-")} to turn it off.`;

/** The same for a switch without an off form. */
const onOrLeave = (flag: string) =>
  `${flag} takes no value and has no --no- form. Write ${flag} to turn it on, or leave it out.`;

function usageMessage(
  error: unknown,
  args: string[],
  options: ParseArgsOptionsConfig,
) {
  const text = errorMessage(error);
  const isSwitch = (name = "") => Object.hasOwn(options, name) && options[name].type === "boolean";
  const valued = /^Option '--([\w-]+)' does not take an argument/.exec(text)?.[1];
  const on = valued?.replace(/^no-/, "");
  if (isSwitch(on) && isSwitch(`no-${on}`)) return onOrOff(`--${on}`);
  const word = /^Unexpected argument '(true|false)'/.exec(text)?.[1];
  const alone =
    valued ??
    /^Unknown option '--no-([\w-]+)'/.exec(text)?.[1] ??
    (word && args[args.indexOf(word) - 1]?.replace(/^--/, ""));
  if (isSwitch(alone)) return onOrLeave(`--${alone}`);
  const flag = /^Option '(?:-\w, )?(--[\w-]+)[^']*' argument is ambiguous/.exec(
    text,
  )?.[1];
  if (!flag) return text.split(/\n|\. /)[0];
  const value = args[args.indexOf(flag) + 1];
  return `${flag} value starts with a dash. Write it as ${flag}=${value}.`;
}

export const tooLarge = () =>
  new CliError(
    "REQUEST_TOO_LARGE",
    `Input exceeds ${agentRequestLimit} bytes.`,
  );

export async function readStdin(io: CliIO) {
  const stdin = io.stdin();
  if (stdin.isTTY)
    throw new CliError(
      "USAGE",
      "stdin is a terminal; pipe JSON into this command.",
    );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stdin) {
    const buffer = Buffer.from(chunk as Uint8Array);
    size += buffer.length;
    if (size > agentRequestLimit) throw tooLarge();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Only a relative path needs the working folder, so only it can fail on a deleted one. */
export function localPath(file: string, flag: string, io: CliIO) {
  if (path.isAbsolute(file)) return path.resolve(file);
  try {
    return path.resolve(io.cwd(), file);
  } catch {
    throw new CliError(
      "USAGE",
      `${flag} is relative but the working folder no longer exists. Use an absolute path.`,
    );
  }
}

export async function readInputFile(file: string, flag: string, io: CliIO) {
  const target = localPath(file, flag, io);
  try {
    if ((await stat(target)).size > agentRequestLimit) throw tooLarge();
    return await readFile(target, "utf8");
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      "USAGE",
      `Could not read ${file}: ${errorMessage(error)}`,
    );
  }
}

export function parseJson(
  text: string,
  source: string,
  details?: { hint?: string },
): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(
      "INVALID_JSON",
      text.trim() ? `${source} is not valid JSON.` : `${source} is empty.`,
      details,
    );
  }
}

/** `--timeout` and `--wait-timeout` are seconds; returns milliseconds. */
export function secondsOption(
  value: string | undefined,
  flag: string,
  max: number,
) {
  if (value === undefined) return undefined;
  const seconds = Number(value);
  if (!(seconds > 0 && seconds <= max))
    throw new CliError(
      "USAGE",
      `${flag} must be greater than 0 and at most ${max}.`,
    );
  return seconds * 1000;
}
