/**
 * Arguments and output of the outreach CLI, with outreach.py's contract: every command prints one
 * {"ok": …} line, a rejected request exits 1, an argument error prints usage to stderr and exits 2.
 * The driver is passed in, so this file stays free of runtime-specific modules.
 */
import { type Db, type Env, dbPath, expandUser, profilePath } from "./db";
import { gradeMain } from "./grade";
import {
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
import { neighborSyncMain } from "./neighbor-sync";
import { createDeps, errorParts, workflowMain } from "./workflow";

export type Driver = { open(file: string): Db; openReadonly(file: string): Db };
export type Io = {
  env: Env;
  /** All of stdin as bytes; read only by commands given `--file -`. */
  stdin(): Uint8Array;
  stdout(text: string): void;
  stderr(text: string): void;
};

type Option = { type: "string" | "boolean" | "int"; required?: boolean; choices?: readonly string[]; metavar?: string; help: string };
type Positional = { name: string; choices?: readonly string[]; help?: string; rest?: boolean };
type Spec = { help: string; options: Record<string, Option>; positionals?: Positional[] };

const prog = "blog-outreach";
/** This table is what the CLI takes. `reels blog-outreach` shows it from a record of its own, and a test compares the two. */
export const globalOptions: Record<string, Option> = {
  db: { type: "string", metavar: "DB", help: "database file (or REELS_OUTREACH_DB)" },
  comments: { type: "string", metavar: "COMMENTS", help: "blog-comments.json to read (default: <profile>/blog-comments.json)" },
};
const inputFile: Record<string, Option> = { file: { type: "string", metavar: "FILE", help: "JSON array, - for stdin (default)" } };
export const commands: Record<string, Spec> = {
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
    positionals: [{ name: "dataset", choices: Object.keys(exportViews) }],
  },
  start: {
    help: "Run for the slot the trigger chose: collect, preview new posts, print a ballot or the pick's report.",
    options: {
      at: { type: "string", metavar: "SLOT", help: "the slot as an option (also --scheduled-at), instead of the argument" },
      "scheduled-at": { type: "string", metavar: "SLOT", help: "the same as --at" },
      "no-jitter": { type: "boolean", help: "accepted for older callers and ignored: start never waits (the trigger decides when to call)" },
    },
    positionals: [{ name: "slot", help: "ISO 8601 time with a timezone (valid for 2 hours), manual, or dry-run" }],
  },
  grade: {
    help: "Optional API-credit grading of a ballot: prints the grades, or why to grade yourself. Never votes.",
    options: {},
    positionals: [{ name: "token" }],
  },
  vote: {
    help: "Grade a ballot from start (run.py vote) and hand the best post to Aside.",
    options: {},
    positionals: [{ name: "token" }, { name: "grades", rest: true }],
  },
  "neighbor-sync": {
    help: "Weekly full read of the blog's neighbor lists (neighbor_sync.py): Aside reads them, or --from-file.",
    options: {
      "dry-run": { type: "boolean", help: "print the changes without storing them" },
      "from-file": { type: "string", metavar: "FROM_FILE", help: "saved Aside output instead of running Aside" },
      only: { type: "string", metavar: "BLOG_IDS", help: "comma-separated blog ids: change only these" },
      "lock-wait-min": { type: "int", metavar: "MINUTES", help: "wait this long for the Aside profile lock (default 20, 0 = give up at once)" },
    },
  },
};
/** Commands with run.py's plain-text output instead of the {"ok": …} line. */
const workflowCommands = new Set(["start", "grade", "vote", "neighbor-sync"]);
export const aliases: Record<string, string> = { finish: "result" };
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
  for (const positional of spec.positionals ?? []) {
    const shown = positional.choices ? "{" + positional.choices.join(",") + "}" : positional.name;
    parts.push(positional.rest ? `${shown} [${shown} ...]` : shown);
  }
  return `usage: ${prog} [--db DB] [--comments COMMENTS] ${command} [-h] ${parts.join(" ")}`.trimEnd();
}

function helpText(command?: string) {
  const lines = [usageLine(command), ""];
  if (!command) {
    lines.push(
      "Blog neighbor outreach. The records (init … export) only store; start and vote run one outreach slot",
      "(KakaoTalk room, public posts, Aside) when the trigger calls; neighbor-sync is neighbor_sync.py.",
      "",
      "commands:",
    );
    for (const [name, spec] of Object.entries(commands)) lines.push(`  ${name.padEnd(12)}${spec.help}`);
    lines.push("", "options:");
    for (const [name, option] of Object.entries(globalOptions)) lines.push(`  ${optionUsage(name, option).padEnd(22)}${option.help}`);
    lines.push("", "Record commands print one JSON line: exit 0 on success, 1 on a rejected request.", "start and vote print run.py's plain report: exit 0, or 1 after a stop or a failure. neighbor-sync prints one JSON line.");
  } else {
    lines.push(commands[command].help);
    const entries = Object.entries(commands[command].options);
    const described = (commands[command].positionals ?? []).filter((positional) => positional.help);
    if (described.length) {
      lines.push("", "positional arguments:");
      for (const positional of described) lines.push(`  ${positional.name.padEnd(34)}${positional.help}`);
    }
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

type Parsed = { command: string; values: Record<string, string | number | boolean | undefined>; positional?: string; positionals: string[] };

/**
 * argparse's rules for this command set: --name value or --name=value, unique prefixes, the last
 * repeat wins. Global options are also taken after the command word (a superset of outreach.py).
 */
export function parseArguments(argv: string[]): Parsed {
  let command: string | undefined;
  const positionals: string[] = [];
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
    const specs = commands[command].positionals ?? [];
    const spec = specs[Math.min(positionals.length, specs.length - 1)];
    if (spec && (positionals.length < specs.length || spec.rest)) {
      if (spec.choices && !spec.choices.includes(token)) throw new UsageError(`argument ${spec.name}: invalid choice: '${token}' (choose from ${choiceList(spec.choices)})`);
      positionals.push(token);
      continue;
    }
    throw new UsageError(`unrecognized arguments: ${argv.slice(index).join(" ")}`);
  }
  if (!command) throw new UsageError("the following arguments are required: command");
  if (command === "start") {
    // Scheduled callers write the slot as an option; it stays one slot, never two.
    const given = [values.at, values["scheduled-at"]].filter((value): value is string => typeof value === "string");
    if (given.length + positionals.length > 1) throw new UsageError("give the slot once: as the argument, --at or --scheduled-at");
    if (given.length) positionals.push(given[0]);
  }
  const missing = Object.entries(commands[command].options).filter(([name, option]) => option.required && values[name] === undefined).map(([name]) => "--" + name);
  missing.push(...(commands[command].positionals ?? []).slice(positionals.length).map((positional) => positional.name));
  if (missing.length) throw new UsageError(`the following arguments are required: ${missing.join(", ")}`);
  return { command, values, positional: positionals[0], positionals };
}

/** "<Python exception name>: <message>", the form outreach.py prints. */
export const describeError = (error: unknown) => errorParts(error).join(": ");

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

/** Runs one command and returns the exit code (a promise for the workflow commands). */
export function main(argv: string[], io: Io, driver: Driver): number | Promise<number> {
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
  if (workflowCommands.has(parsed.command)) {
    const commentsFile = expandUser(String(parsed.values.comments ?? profilePath(io.env) + "/blog-comments.json"), io.env);
    const deps = createDeps({ env: io.env, dbFile: file, commentsFile, open: driver.open });
    if (parsed.command === "neighbor-sync")
      return neighborSyncMain(
        {
          dryRun: parsed.values["dry-run"] === true,
          fromFile: parsed.values["from-file"] as string | undefined,
          only: parsed.values.only === undefined ? undefined : String(parsed.values.only).split(","),
          lockWaitMin: parsed.values["lock-wait-min"] as number | undefined,
        },
        deps,
        io.stdout,
      );
    if (parsed.command === "grade") return gradeMain(parsed.positionals[0], deps, io.stdout);
    return workflowMain(parsed.command as "start" | "vote", parsed.positionals, deps, io.stdout);
  }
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
