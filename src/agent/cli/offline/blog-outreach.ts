/**
 * `reels blog-outreach <command>`: the blog neighbor outreach records. The records live in a Bun program
 * (pipelines/blog-outreach-bun, bundled as blog-outreach.js next to reels.mjs) because they use
 * bun:sqlite; this builtin only finds bun and that program, then hands over the arguments, stdin,
 * stdout, stderr and exit code untouched. stdout is the Bun program's own `{"ok": …}` line (start/vote:
 * run.py's plain report), not a reels document. No timeout: `start` can run for over half an hour.
 *
 * The Bun program is the only judge of the arguments: it takes an option's unique prefix, a negative number and the
 * last of a repeated option, which this CLI's own parser refuses. The record below serves help, completion and
 * suggestions; tests/unit/blog-outreach-cli.test.ts compares it with that program's table.
 */
import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import { constants as osConstants } from "node:os";
import path from "node:path";
import { resolveBun } from "../../../shared/node/find-bun.mjs";
import type { CommandContext, OptionRecord, PassthroughRecord } from "../command";
import { CliError } from "../outcome";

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
  const { bun, invalidConfigured } = resolveBun(env);
  if (bun) return bun;
  if (invalidConfigured) {
    throw missing(`REELS_BUN is not an executable file: ${invalidConfigured}`, "Point REELS_BUN at the bun binary, or unset it to search PATH and ~/.bun/bin/bun.");
  }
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

/** Runs the records with bun and resolves the exit code; the child writes stdout and stderr itself. */
async function handOver({ io, scope }: CommandContext, action: string, args: string[]) {
  const bun = findBun(io.env);
  const runner = findRunner(io.script);
  // How this CLI was started, so the records can call `reels` back.
  const launcher = [process.execPath, ...process.execArgv, ...(io.script ? [io.script] : [])];
  const env = { ...io.env, REELS_CLI: JSON.stringify(launcher) };
  return new Promise<{ data: null; exitCode: number }>((resolve, reject) => {
    const child = spawn(bun, [runner, ...args], { stdio: "inherit", env });
    scope.inFlight =
      action === "export"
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
      resolve({ data: null, exitCode: code ?? (signal ? 128 + (osConstants.signals[signal] ?? 0) : 1) });
    });
  });
}

const text = (value: string, summary: string) => ({ type: "string", value, summary }) as const;
const input = { file: text("json|-", "JSON array to store. Default: stdin.") };
const neighborStatuses = ["unknown", "none", "requested", "mutual"];
const neighborStatus = (summary: string): OptionRecord => ({ type: "string", choices: neighborStatuses, summary });
/** A command that stores or reads records on this Mac only. */
const record = { readOnly: false } as const;
/** A command that reads or acts on pages outside this Mac. */
const online = { readOnly: false, effects: { openWorld: true } } as const;

export const blogOutreach: PassthroughRecord = {
  name: "blog-outreach",
  summary: "Blog neighbor outreach in one SQLite file: the records, and the scheduled start and vote.",
  needsApp: false,
  guide: "blog-outreach",
  notes: `The record commands only store; start and vote run the scheduled outreach (KakaoTalk room, public posts, Aside).
Their KakaoTalk room, blog id and Aside profile come from workflow-config.json next to the database.
Output is the records' own contract, not a reels document: one {"ok": true, "data": …} line, a rejection is ok
false with exit 1, and an argument error exits 2 with usage on stderr and nothing on stdout. start and vote print
one plain line, exit 0, or 1 after a stop or a failure (the stack goes to workflow-errors.log next to the database).
Runs with bun: REELS_BUN, then PATH, then ~/.bun/bin/bun. REELS_USER_DATA selects the profile.`,
  examples: ["reels blog-outreach candidates --limit 1"],
  globalOptions: {
    db: text("file", "The database. Default: REELS_OUTREACH_DB, else <profile>/blog-outreach/outreach.sqlite."),
    comments: text("file", "The blog-comments.json to read. Default: the profile's."),
  },
  passthrough: handOver,
  actions: {
    init: {
      ...record,
      summary: "Create or upgrade the database; prints its path and schema version.",
      options: {},
      examples: ["reels blog-outreach init"],
    },
    ingest: {
      ...record,
      summary: "Store collected messages and the posts they link.",
      options: input,
      examples: ["reels blog-outreach ingest --file ./messages.json"],
    },
    candidates: {
      ...record,
      summary: "Posts that may be picked, best first.",
      options: {
        unscored: { type: "boolean", summary: "Posts without a score instead." },
        limit: text("n", "At most this many. Default: 20."),
      },
      examples: ["reels blog-outreach candidates --limit 1"],
    },
    score: {
      ...record,
      summary: "Store scores and filters for ingested posts.",
      options: input,
      examples: ["reels blog-outreach score --file ./scores.json"],
    },
    select: {
      ...record,
      summary: "Pick a post: prints action_id and excludes its blog.",
      options: { "post-url": { ...text("url", "The Naver blog post."), required: true } },
      examples: ["reels blog-outreach select --post-url https://m.blog.naver.com/demo_blog/123"],
    },
    result: {
      ...record,
      summary: "How a selected action ended.",
      aliases: ["finish"],
      options: {
        "action-id": { ...text("id", "From select."), required: true },
        result: {
          type: "string",
          choices: ["success", "partial", "failed", "skipped", "unknown"],
          required: true,
          summary: "partial whenever anything reached Naver.",
        },
        "comment-file": text("path", "UTF-8 file with the comment as posted."),
        "neighbor-status": neighborStatus("The neighbor relation as observed."),
        note: text("text", "Free text."),
      },
      examples: ["reels blog-outreach result --action-id sample --result skipped"],
    },
    neighbor: {
      ...record,
      summary: "Correct a confirmed neighbor relation.",
      options: {
        "blog-id": { ...text("id", "The Naver blog id."), required: true },
        status: { ...neighborStatus("The relation it has now."), required: true },
      },
      examples: ["reels blog-outreach neighbor --blog-id demo_blog --status mutual"],
    },
    export: {
      readOnly: true,
      summary: "JSON lines of an analytics view; no senders, messages or comments.",
      positionals: [{ name: "dataset", choices: ["posts", "actions", "blacklist"] }],
      options: {},
      examples: ["reels blog-outreach export actions"],
    },
    start: {
      ...online,
      summary: "Run one slot the trigger chose, at once: collect the room, preview new posts, print a ballot (JSON) or the pick's report.",
      notes: "Give the slot once: as the argument, --at or --scheduled-at.",
      positionals: [
        {
          name: "slot",
          words: ["manual", "dry-run"],
          summary: "ISO 8601 time with a timezone, valid for 2 hours; manual is now, dry-run touches nothing.",
        },
      ],
      options: {
        at: text("slot", "The slot as an option."),
        "scheduled-at": text("slot", "The same as --at."),
        "no-jitter": { type: "boolean", summary: "Accepted for older callers and ignored: start never waits." },
      },
      examples: ["reels blog-outreach start dry-run"],
    },
    grade: {
      ...online,
      summary: 'Optional API-credit grading (off unless "gradeApi" is set): prints the grades for vote, or why to grade yourself. Never votes.',
      positionals: [{ name: "token", summary: "The ballot's token, from start." }],
      options: {},
      examples: ["reels blog-outreach grade 0123456789abcdef01234567"],
    },
    vote: {
      ...online,
      summary: "Grade a ballot; Aside then handles the best post.",
      positionals: [
        { name: "token", summary: "The ballot's token, from start." },
        { name: "grades", rest: true, summary: "One per post, such as 54E 00H." },
      ],
      options: {},
      examples: ["reels blog-outreach vote 0123456789abcdef01234567 54E 00H"],
    },
    "neighbor-sync": {
      ...online,
      summary: "Weekly full read of the neighbor lists by Aside, or of a saved output. Prints one JSON line.",
      notes: "Only a complete read lowers a status.",
      options: {
        "dry-run": { type: "boolean", summary: "Print the changes without storing them." },
        "from-file": text("path", "Saved Aside output, instead of running Aside."),
        only: text("ids", "Blog ids separated by commas: change only these."),
        "lock-wait-min": text("n", "Wait this many minutes for the Aside profile lock. Default: 20; 0 gives up at once."),
      },
      examples: ["reels blog-outreach neighbor-sync --dry-run"],
    },
  },
};
