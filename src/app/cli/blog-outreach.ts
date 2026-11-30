/**
 * `reels blog-outreach <command>`: the blog neighbor outreach records. The records live in a Bun program
 * (pipelines/blog-outreach-bun, bundled as blog-outreach.js next to reels.mjs) because they use
 * bun:sqlite; this builtin only finds bun and that program, then hands over the arguments, stdin,
 * stdout, stderr and exit code untouched. stdout is the Bun program's own `{"ok": …}` line (start/vote:
 * run.py's plain report), not a reels document. No timeout: `start` can run for over half an hour.
 */
import { spawn as spawnProcess, type ChildProcess, type SpawnOptions } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { constants as osConstants, homedir } from "node:os";
import path from "node:path";
import { CliError, type ErrorDetails } from "./outcome";

export const blogOutreachCommands = ["init", "ingest", "candidates", "score", "select", "result", "finish", "neighbor", "export", "start", "grade", "vote", "neighbor-sync"] as const;
export const blogOutreachUsage = "reels blog-outreach <init|ingest|candidates|score|select|result|neighbor|export|start|grade|vote|neighbor-sync> [options]";
export const blogOutreachHelp = `Usage: ${blogOutreachUsage}
Blog neighbor outreach in one SQLite file. The record commands only store; start and vote run the
scheduled outreach (KakaoTalk room, public posts, Aside) with run.py's plain-text report.
  init                                      Create or upgrade the database; prints its path and schema version.
  ingest [--file <json|->]                  Store collected messages and the posts they link (stdin by default).
  candidates [--unscored] [--limit <n>]     Posts that may be picked, best first (default 20).
  score [--file <json|->]                   Store scores and filters for ingested posts.
  select --post-url <url>                   Pick a post: prints action_id and excludes its blog.
  result --action-id <id> --result <success|partial|failed|skipped|unknown>
         [--comment-file <path>] [--neighbor-status <unknown|none|requested|mutual>] [--note <text>]
                                            How a selected action ended. Alias: finish.
  neighbor --blog-id <id> --status <unknown|none|requested|mutual>
                                            Correct a confirmed neighbor relation.
  export <posts|actions>                    JSON lines of an analytics view; no senders, messages or comments.
  start <ISO time|manual|dry-run>           Scheduled run: waits 0-30 min, collects the room, previews new posts,
                                            prints a ballot (JSON) or the pick's report. dry-run touches nothing.
                                            The slot may also be --scheduled-at <ISO> (or --at); --no-jitter skips the wait.
  grade <token>                             Optional API-credit grading (off unless "gradeApi" is set): one JSON
                                            line with the grades for vote, or why to grade yourself. Never votes.
  vote <token> <grades...>                  Grade a ballot (e.g. 54E 00H), then Aside handles the best post.
  neighbor-sync [--dry-run] [--from-file <path>]
                                            Weekly full read of the neighbor lists by Aside (or a saved output);
                                            only a complete read lowers a status. Prints one JSON line.
Options for every command: --db <file> (or REELS_OUTREACH_DB), --comments <blog-comments.json>.
The default database is <profile>/blog-outreach/outreach.sqlite; REELS_USER_DATA selects the profile.
Output is the records' own contract, as pipelines/blog-outreach/outreach.py printed it: one
{"ok": true, "data": …} line, a rejection is ok false with exit 1, and an argument error exits 2 with
usage on stderr. start and vote print one plain line, exit 0, or 1 after a stop or a failure (the stack
goes to workflow-errors.log next to the database). Their KakaoTalk room, blog id and Aside profile come
from workflow-config.json next to the database (see pipelines/blog-outreach-bun/README.md).
Runs with bun: REELS_BUN, then PATH, then ~/.bun/bin/bun. Works without the app.
Example: reels blog-outreach candidates --limit 1`;
const valueOptions = ["--db", "--comments", "--file", "--limit", "--post-url", "--action-id", "--result", "--comment-file", "--neighbor-status", "--note", "--blog-id", "--status", "--from-file"];
export const blogOutreachWords = () => [...blogOutreachCommands, "posts", "actions", "dry-run", "manual", ...valueOptions, "--unscored", "--dry-run", "--help"];
export const blogOutreachValueWords = () => valueOptions;

/** Where the outreach program and bun live. */
export type BlogOutreachContext = {
  env: NodeJS.ProcessEnv;
  /** The real path of the running reels entry (reels.mjs, or src/app/cli/main.ts in development). */
  script: string | undefined;
  /** How this CLI was started, passed on as REELS_CLI so the records can call `reels` back. */
  execPath: string;
  execArgv: readonly string[];
};
export type BlogOutreachScope = { readOnly?: boolean; inFlight?: ErrorDetails; signal: AbortSignal; settle?: Promise<unknown> };
type Spawn = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;

function executable(file: string) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}
function existing(file: string) {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

const missing = (message: string, hint: string) =>
  new CliError("BUN_NOT_FOUND", message, { retry: "no", writeOutcome: "not_applied", hint });

/** REELS_BUN, then the first bun on PATH, then ~/.bun/bin/bun. */
export function findBun(env: NodeJS.ProcessEnv) {
  const configured = env.REELS_BUN;
  if (configured) {
    if (executable(configured)) return configured;
    throw missing(`REELS_BUN is not an executable file: ${configured}`, "Point REELS_BUN at the bun binary, or unset it to search PATH and ~/.bun/bin/bun.");
  }
  for (const folder of (env.PATH ?? "").split(path.delimiter)) {
    if (!folder) continue;
    const candidate = path.join(folder, "bun");
    if (executable(candidate)) return candidate;
  }
  const fallback = path.join(env.HOME || homedir(), ".bun/bin/bun");
  if (executable(fallback)) return fallback;
  throw missing("bun was not found: set REELS_BUN, put bun on PATH, or install it at ~/.bun/bin/bun.", "Install bun (https://bun.sh) or set REELS_BUN to its absolute path.");
}

/** The bundled program next to reels.mjs, else the repository source when running from src/. */
export function findRunner(script: string | undefined) {
  if (!script) throw new CliError("RUNNER_NOT_FOUND", "The reels entry path is unknown, so blog-outreach.js cannot be found.", { retry: "no", writeOutcome: "not_applied" });
  const folder = path.dirname(script);
  const candidates = [path.join(folder, "blog-outreach.js"), path.resolve(folder, "../../../pipelines/blog-outreach-bun/cli.ts")];
  const found = candidates.find(existing);
  if (found) return found;
  throw new CliError("RUNNER_NOT_FOUND", `blog-outreach.js is missing next to ${script}.`, {
    retry: "no",
    writeOutcome: "not_applied",
    hint: "Rebuild the CLI with npm run build:desktop; the build writes dist-cli/blog-outreach.js beside reels.mjs.",
  });
}

/** The first word that is not an option or an option's value: the records' command. */
function commandWord(args: string[]) {
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (token === "--db" || token === "--comments") index++;
    else if (!token.startsWith("-")) return token;
  }
  return undefined;
}

/** Runs the records with bun and resolves the exit code; the child writes stdout and stderr itself. */
export async function blogOutreachCommand(
  args: string[],
  ctx: BlogOutreachContext,
  scope: BlogOutreachScope,
  spawn: Spawn = spawnProcess,
): Promise<{ data: { help: string } } | { exitCode: number }> {
  if (!args.length || args.includes("--help") || args.includes("-h")) return { data: { help: blogOutreachHelp } };
  const command = commandWord(args);
  if (command === undefined)
    throw new CliError("USAGE", "blog-outreach needs a command.", { usage: blogOutreachUsage, didYouMean: [...blogOutreachCommands] });
  if (!(blogOutreachCommands as readonly string[]).includes(command))
    throw new CliError("USAGE", `Unknown blog-outreach command: ${command}`, { usage: blogOutreachUsage, didYouMean: [...blogOutreachCommands] });
  scope.readOnly = command === "export";
  const bun = findBun(ctx.env);
  const runner = findRunner(ctx.script);
  const env = { ...ctx.env, REELS_CLI: JSON.stringify([ctx.execPath, ...ctx.execArgv, ...(ctx.script ? [ctx.script] : [])]) };
  return new Promise((resolve, reject) => {
    const child = spawn(bun, [runner, ...args], { stdio: "inherit", env });
    scope.inFlight =
      command === "export"
        ? { retry: "safe", writeOutcome: "none" }
        : { retry: "inspect_first", writeOutcome: "unknown", next: ["reels blog-outreach candidates"] };
    const exited = new Promise<void>((done) => child.once("close", () => done()));
    scope.settle = exited;
    // reels turns the first signal into an abort; the records get it too and end on their own terms.
    const forward = () => child.kill("SIGTERM");
    scope.signal.addEventListener("abort", forward, { once: true });
    child.once("error", (error) => {
      scope.signal.removeEventListener("abort", forward);
      reject(missing(`bun could not start: ${error.message}`, "Check REELS_BUN or the bun installation."));
    });
    child.once("close", (code, signal) => {
      scope.signal.removeEventListener("abort", forward);
      resolve({ exitCode: code ?? (signal ? 128 + (osConstants.signals[signal] ?? 0) : 1) });
    });
  });
}
