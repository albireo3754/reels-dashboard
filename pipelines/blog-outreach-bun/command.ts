/**
 * Arguments and output of the outreach CLI, with outreach.py's contract: every command prints one
 * {"ok": …} line, a rejected request exits 1, an argument error prints usage to stderr and exits 2.
 * The driver is passed in, so this file stays free of runtime-specific modules.
 */
import { type Db, type Env, dbPath, expandUser, profilePath } from "./db";
import {
  PyError,
  Rejected,
  actionResults,
  candidates,
  decodeUtf8,
  exportRows,
  exportViews,
  finish,
  ingest,
  neighbor,
  neighborStatuses,
  parseJson,
  pyStrip,
  readUtf8,
  schemaVersion,
  score,
  select,
} from "./outreach";
import { dumps } from "./pyjson";

export type Driver = { open(file: string): Db; openReadonly(file: string): Db };
export type Io = {
  env: Env;
  /** All of stdin as bytes; read only by commands given `--file -`. */
  stdin(): Uint8Array;
  stdout(text: string): void;
  stderr(text: string): void;
};

type Option = { type: "string" | "boolean" | "int"; required?: boolean; choices?: readonly string[]; metavar?: string; help: string };
type Spec = { help: string; options: Record<string, Option>; positional?: { name: string; choices: readonly string[] } };

const prog = "blog-outreach";
const globalOptions: Record<string, Option> = {
  db: { type: "string", metavar: "DB", help: "database file (or REELS_OUTREACH_DB)" },
  comments: { type: "string", metavar: "COMMENTS", help: "blog-comments.json to read (default: <profile>/blog-comments.json)" },
};
const inputFile: Record<string, Option> = { file: { type: "string", metavar: "FILE", help: "JSON array, - for stdin (default)" } };
const commands: Record<string, Spec> = {
  init: { help: "Create or upgrade the database and print its path and schema version.", options: {} },
  ingest: { help: "Store collected messages and the blog posts they link.", options: inputFile },
  candidates: {
    help: "Posts that may be picked, best first.",
    options: {
      unscored: { type: "boolean", help: "posts without a score instead" },
      limit: { type: "int", metavar: "LIMIT", help: "at most this many (default 20)" },
    },
  },
  score: { help: "Store scores and filters for ingested posts.", options: inputFile },
  select: { help: "Pick a post: issues an action_id and excludes its blog.", options: { "post-url": { type: "string", required: true, metavar: "POST_URL", help: "Naver blog post URL" } } },
  result: {
    help: "Record how a selected action ended (alias: finish).",
    options: {
      "action-id": { type: "string", required: true, metavar: "ACTION_ID", help: "from select" },
      result: { type: "string", required: true, choices: actionResults, help: "outcome" },
      "comment-file": { type: "string", metavar: "COMMENT_FILE", help: "UTF-8 file with the comment as posted" },
      "neighbor-status": { type: "string", choices: neighborStatuses, help: "observed neighbor relation" },
      note: { type: "string", metavar: "NOTE", help: "free text" },
    },
  },
  neighbor: {
    help: "Correct a blog's confirmed neighbor relation.",
    options: {
      "blog-id": { type: "string", required: true, metavar: "BLOG_ID", help: "Naver blog id" },
      status: { type: "string", required: true, choices: neighborStatuses, help: "neighbor relation" },
    },
  },
  export: {
    help: "Read-only JSONL of an analytics view (export.py): no senders, messages or comments.",
    options: {},
    positional: { name: "dataset", choices: Object.keys(exportViews) },
  },
};
const aliases: Record<string, string> = { finish: "result" };
export const commandNames = [...Object.keys(commands), ...Object.keys(aliases)];

class UsageError extends Error {}
class HelpRequest extends Error {}

const choiceList = (choices: readonly string[]) => choices.map((choice) => `'${choice}'`).join(", ");
const optionUsage = (name: string, option: Option) =>
  option.type === "boolean" ? `--${name}` : `--${name} ${option.choices ? "{" + option.choices.join(",") + "}" : option.metavar}`;

function usageLine(command?: string) {
  if (!command) return `usage: ${prog} [-h] [--db DB] [--comments COMMENTS] {${Object.keys(commands).join(",")}} ...`;
  const spec = commands[command];
  const parts = Object.entries(spec.options).map(([name, option]) => (option.required ? optionUsage(name, option) : `[${optionUsage(name, option)}]`));
  if (spec.positional) parts.push("{" + spec.positional.choices.join(",") + "}");
  return `usage: ${prog} [--db DB] [--comments COMMENTS] ${command} [-h] ${parts.join(" ")}`.trimEnd();
}

function helpText(command?: string) {
  const lines = [usageLine(command), ""];
  if (!command) {
    lines.push("Blog neighbor outreach records. Stores only: nothing here contacts Naver or KakaoTalk.", "", "commands:");
    for (const [name, spec] of Object.entries(commands)) lines.push(`  ${name.padEnd(12)}${spec.help}`);
    lines.push("", "options:");
    for (const [name, option] of Object.entries(globalOptions)) lines.push(`  ${optionUsage(name, option).padEnd(22)}${option.help}`);
    lines.push("", "Every command prints one JSON line. Exit 0 on success, 1 on a rejected request.");
  } else {
    lines.push(commands[command].help);
    const entries = Object.entries(commands[command].options);
    if (entries.length) {
      lines.push("", "options:");
      for (const [name, option] of entries) lines.push(`  ${optionUsage(name, option).padEnd(34)}${option.help}`);
    }
  }
  return lines.join("\n") + "\n";
}

/** int() of argparse: surrounding spaces, a sign and single underscores between digits. */
function parseInt10(value: string) {
  if (!/^\s*[+-]?[0-9]+(?:_[0-9]+)*\s*$/.test(value)) return undefined;
  return Number(value.trim().replaceAll("_", ""));
}

type Parsed = { command: string; values: Record<string, string | number | boolean | undefined>; positional?: string };

/**
 * argparse's rules for this command set: --name value or --name=value, unique prefixes, the last
 * repeat wins. Global options are also taken after the command word (a superset of outreach.py).
 */
export function parseArguments(argv: string[]): Parsed {
  let command: string | undefined;
  let positional: string | undefined;
  const values: Parsed["values"] = {};
  const known = () => ({ ...globalOptions, ...(command ? commands[command].options : {}) });
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "-h" || token === "--help") throw new HelpRequest(command ?? "");
    if (token.startsWith("--") && token.length > 2) {
      const [written, inline] = token.includes("=") ? [token.slice(2, token.indexOf("=")), token.slice(token.indexOf("=") + 1)] : [token.slice(2), undefined];
      const options = known();
      const matches = Object.hasOwn(options, written) ? [written] : Object.keys(options).filter((name) => name.startsWith(written));
      if (matches.length > 1) throw new UsageError(`ambiguous option: --${written} could match ${matches.map((name) => "--" + name).join(", ")}`);
      if (!matches.length) throw new UsageError(`unrecognized arguments: ${token}`);
      const name = matches[0];
      const option = options[name];
      if (option.type === "boolean") {
        if (inline !== undefined) throw new UsageError(`argument --${name}: ignored explicit argument '${inline}'`);
        values[name] = true;
        continue;
      }
      let value = inline;
      if (value === undefined) {
        const next = argv[index + 1];
        if (next === undefined || (next.startsWith("-") && next !== "-" && !/^-[0-9]+$|^-[0-9]*\.[0-9]+$/.test(next)))
          throw new UsageError(`argument --${name}: expected one argument`);
        value = next;
        index++;
      }
      if (option.choices && !option.choices.includes(value))
        throw new UsageError(`argument --${name}: invalid choice: '${value}' (choose from ${choiceList(option.choices)})`);
      if (option.type === "int") {
        const number = parseInt10(value);
        if (number === undefined) throw new UsageError(`argument --${name}: invalid int value: '${value}'`);
        values[name] = number;
      } else values[name] = value;
      continue;
    }
    if (!command) {
      const name = aliases[token] ?? token;
      if (!Object.hasOwn(commands, name))
        throw new UsageError(`argument command: invalid choice: '${token}' (choose from ${choiceList(commandNames)})`);
      command = name;
      continue;
    }
    const spec = commands[command].positional;
    if (spec && positional === undefined) {
      if (!spec.choices.includes(token)) throw new UsageError(`argument ${spec.name}: invalid choice: '${token}' (choose from ${choiceList(spec.choices)})`);
      positional = token;
      continue;
    }
    throw new UsageError(`unrecognized arguments: ${argv.slice(index).join(" ")}`);
  }
  if (!command) throw new UsageError("the following arguments are required: command");
  const missing = Object.entries(commands[command].options).filter(([name, option]) => option.required && values[name] === undefined).map(([name]) => "--" + name);
  if (commands[command].positional && positional === undefined) missing.push(commands[command].positional!.name);
  if (missing.length) throw new UsageError(`the following arguments are required: ${missing.join(", ")}`);
  return { command, values, positional };
}

const errnoText: Record<string, [string, string]> = {
  ENOENT: ["FileNotFoundError", "No such file or directory"],
  EACCES: ["PermissionError", "Permission denied"],
  EPERM: ["PermissionError", "Operation not permitted"],
  EISDIR: ["IsADirectoryError", "Is a directory"],
  ENOTDIR: ["NotADirectoryError", "Not a directory"],
  EEXIST: ["FileExistsError", "File exists"],
};

/** "<Python exception name>: <message>", the form outreach.py prints. */
export function describeError(error: unknown) {
  if (error instanceof Rejected || error instanceof PyError) return `${error.name}: ${error.message}`;
  const failure = error as Error & { code?: unknown; errno?: number; path?: string };
  if (failure?.name === "SQLiteError")
    return `${String(failure.code ?? "").startsWith("SQLITE_CONSTRAINT") ? "IntegrityError" : "OperationalError"}: ${failure.message}`;
  if (typeof failure?.code === "string" && /^E[A-Z]+$/.test(failure.code)) {
    const [name, text] = errnoText[failure.code] ?? ["OSError", failure.message];
    return `${name}: [Errno ${Math.abs(failure.errno ?? 0)}] ${text}${failure.path ? `: '${failure.path}'` : ""}`;
  }
  return `${failure?.name ?? "Error"}: ${failure?.message ?? String(error)}`;
}

function readItems(io: Io, file: string) {
  const items = parseJson(file === "-" ? decodeUtf8(io.stdin()) : readUtf8(file));
  if (!Array.isArray(items) || !items.every((item) => item !== null && typeof item === "object" && !Array.isArray(item)))
    throw new Rejected("input must be an array of objects");
  return items as Record<string, unknown>[];
}

function runCommand(db: Db, file: string, parsed: Parsed, io: Io) {
  const { command, values } = parsed;
  const comments = expandUser(String(values.comments ?? profilePath(io.env) + "/blog-comments.json"), io.env);
  switch (command) {
    case "init":
      return { db: file, schema_version: schemaVersion(db) };
    case "ingest":
    case "score": {
      const items = readItems(io, String(values.file ?? "-"));
      return command === "ingest" ? ingest(db, items) : score(db, items);
    }
    case "candidates":
      return candidates(db, comments, values.unscored === true, Math.max(0, Number(values.limit ?? 20)));
    case "select":
      return select(db, comments, values["post-url"]);
    case "result": {
      const commentFile = values["comment-file"] as string | undefined;
      const comment = commentFile ? pyStrip(readUtf8(commentFile)) : null;
      return finish(db, String(values["action-id"]), String(values.result), comment,
        (values["neighbor-status"] as string | undefined) ?? null, (values.note as string | undefined) ?? null);
    }
    default:
      return neighbor(db, String(values["blog-id"]), String(values.status));
  }
}

/** Runs one command and returns the exit code. */
export function main(argv: string[], io: Io, driver: Driver): number {
  let parsed: Parsed;
  try {
    parsed = parseArguments(argv);
  } catch (error) {
    if (error instanceof HelpRequest) {
      io.stdout(helpText(error.message || undefined));
      return 0;
    }
    if (!(error instanceof UsageError)) throw error;
    const command = argv.map((token) => aliases[token] ?? token).find((token) => Object.hasOwn(commands, token));
    io.stderr(`${usageLine(command)}\n${prog}: error: ${error.message}\n`);
    return 2;
  }
  const file = dbPath(parsed.values.db as string | undefined, io.env);
  if (parsed.command === "export") {
    // export.py: JSON lines of one view, nothing else on stdout; a failure goes to stderr.
    let db: Db | undefined;
    try {
      db = driver.openReadonly(file);
      for (const row of exportRows(db, parsed.positional as keyof typeof exportViews)) io.stdout(dumps(row) + "\n");
      return 0;
    } catch (error) {
      io.stderr(`${prog}: ${describeError(error)}\n`);
      return 1;
    } finally {
      db?.close();
    }
  }
  let db: Db | undefined;
  try {
    db = driver.open(file);
    const data = runCommand(db, file, parsed, io);
    io.stdout(dumps({ ok: true, data }) + "\n");
    return 0;
  } catch (error) {
    io.stdout(dumps({ ok: false, error: describeError(error) }) + "\n");
    return 1;
  } finally {
    db?.close();
  }
}
