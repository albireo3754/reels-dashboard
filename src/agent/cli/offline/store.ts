import os from "node:os";
import path from "node:path";
import { errorMessage } from "../../../shared/lib/errors";
import { profileStore, storeFileOf } from "../../../backend/storage/unified-store";
import { SCHEMA_VERSION, schemaVersionOf } from "../../../backend/storage/schema";
import { projectProgress } from "../../../domain/content/project-progress";
import { CliError, exitCodes } from "../outcome";
import { localPath, parseOptions, wantsHelp, type CliIO } from "../tool-command";
import { migrateStore, MigrationRefused, type MigrationMode } from "../../../backend/migration/store-migrate";

export const storeOptions = {
  "dry-run": { type: "boolean" },
  apply: { type: "boolean" },
  verify: { type: "boolean" },
  link: { type: "string", multiple: true },
  "accept-missing-run": { type: "string", multiple: true },
  "workflow-data": { type: "string" },
} as const;
export const storeWords = ["migrate", "status", "link-run", "--dry-run", "--apply", "--verify", "--link", "--accept-missing-run", "--workflow-data"];
export const storeUsage =
  "reels store migrate (--dry-run|--apply|--verify) [--link <runId>=<projectId>]... [--accept-missing-run <runId>]... [--workflow-data <dir>] | reels store status | reels store link-run <runId> <projectId>";
export const storeHelp = `Usage: ${storeUsage}
The unified store (<profile>/reels.sqlite) holds content cards, their channel outputs, workflow
run records, input forms and blog reference folders for the app, MCP, CLI, mobile bridge and
autopilot. See docs/unified-store.md.

migrate --dry-run  Read every source and report what would be written. Writes nothing.
migrate --apply    Back the sources up to <profile>/store-backups/<time>/, then create
                   reels.sqlite. Sources are never changed or removed. Running it again with
                   the same sources changes nothing; a store that already differs is refused.
migrate --verify   Compare every stored row and field with a store built from the sources now,
                   and the sources with the hash apply recorded (run right after --apply).
                   Reuses apply's --link and --accept-missing-run when none are given.
  --link <runId>=<projectId>   Owner for a run whose projectId names no card (repeatable).
                               A run ID that is not in the sources is an error.
  --accept-missing-run <runId> Leave out a run listed in runs.sqlite whose checkpoint cannot be
                               read (repeatable). Without it such a run fails apply and verify.
  --workflow-data <dir>        Workflow data folder. Default: REELS_WORKFLOW_DATA or
                               ~/.local/share/reels-dashboard/workflows.
Every migrate mode refuses while the app or a workflow server (embedded or npm run
start:server) is running for this profile, and while another migration holds its lock.
Apply also refuses source card fields it cannot keep as written (UNPRESERVABLE_FIELDS).
status             Whether the profile uses the store, its schema version and row counts.
link-run           Tie a run (for example an unlinked migrated one) to a card.
REELS_USER_DATA selects the profile.
Example: reels store migrate --dry-run
Example: reels store migrate --apply && reels store migrate --verify`;

const workflowRoot = (value: string | undefined, io: CliIO) =>
  value
    ? localPath(value, "--workflow-data", io)
    : io.env.REELS_WORKFLOW_DATA
      ? path.resolve(io.env.REELS_WORKFLOW_DATA)
      : path.join(os.homedir(), ".local/share/reels-dashboard/workflows");

function parseLinks(values: string[] | undefined) {
  const links: Record<string, string> = {};
  for (const value of values ?? []) {
    const match = /^([^=\s]+)=([^=\s]+)$/.exec(value);
    if (!match) throw new CliError("USAGE", `--link must be <runId>=<projectId>: ${value}`, { usage: storeUsage });
    links[match[1]] = match[2];
  }
  return links;
}

const busy = (code: MigrationRefused["code"]) => code === "APP_RUNNING" || code === "MIGRATION_RUNNING" || code === "SOURCES_CHANGED";
const conflict = (code: MigrationRefused["code"]) =>
  code === "STORE_DIVERGED" || code === "RUNS_MISSING" || code === "UNPRESERVABLE_FIELDS";

export async function storeCommand(
  args: string[],
  { root, io }: { root: string; io: CliIO },
  scope: { readOnly?: boolean },
) {
  if (wantsHelp(args, storeOptions)) return { data: null, raw: storeHelp };
  const [command, ...rest] = args;
  if (command === "status") {
    scope.readOnly = true;
    const store = profileStore(root);
    if (!store)
      return { data: { storeFile: storeFileOf(root), unified: false, schemaVersion: null, codeSchemaVersion: SCHEMA_VERSION } };
    const count = (table: string) =>
      Number((store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
    const runs = store.runs();
    return {
      data: {
        storeFile: store.file,
        unified: true,
        schemaVersion: schemaVersionOf(store.db),
        codeSchemaVersion: SCHEMA_VERSION,
        counts: {
          projects: count("projects"),
          outputs: count("outputs"),
          runs: runs.length,
          runsUnlinked: runs.filter((r) => !r.projectId).length,
          forms: count("experience_records"),
          blogReferences: count("blog_references"),
        },
        unlinkedRuns: runs.filter((r) => !r.projectId).map((r) => ({ runId: r.runId, title: r.title, workspace: r.workspace })),
        progress: [...projectProgress(runs).values()].map(({ projectId, summary, runId }) => ({ projectId, summary, runId })),
      },
    };
  }
  if (command === "link-run") {
    const [runId, projectId, ...extra] = rest;
    if (!runId || !projectId || extra.length)
      throw new CliError("USAGE", "link-run needs <runId> <projectId>.", { usage: storeUsage });
    const store = profileStore(root);
    if (!store) throw new CliError("STORE_MISSING", `${storeFileOf(root)} does not exist; run reels store migrate --apply first.`, { exitCode: exitCodes.usage, retry: "fix_input", writeOutcome: "not_applied" });
    try {
      return { data: store.linkRun(runId, projectId) };
    } catch (error) {
      throw new CliError("INVALID_INPUT", errorMessage(error).replace(/^[A-Z_]+:\s*/, ""));
    }
  }
  if (command !== "migrate") throw new CliError("USAGE", "Use reels store migrate, status or link-run.", { usage: storeUsage });
  const options = parseOptions(rest, storeOptions, storeUsage);
  const modes = (["dry-run", "apply", "verify"] as const).filter((m) => options[m]);
  if (modes.length !== 1)
    throw new CliError("USAGE", "Choose exactly one of --dry-run, --apply, --verify.", { usage: storeUsage });
  const mode: MigrationMode = modes[0];
  if (mode !== "apply") scope.readOnly = true;
  try {
    const report = await migrateStore({
      mode,
      profile: root,
      workflowRoot: workflowRoot(options["workflow-data"], io),
      links: parseLinks(options.link),
      acceptMissingRuns: options["accept-missing-run"],
    });
    if (report.result === "mismatch")
      throw new CliError("STORE_MISMATCH", `The store differs from the sources in ${report.mismatches.length} place(s).`, {
        exitCode: exitCodes.conflict,
        retry: "inspect_first",
        writeOutcome: "none",
        hint: report.mismatches.slice(0, 20).join("; "),
      });
    return { data: report };
  } catch (error) {
    if (error instanceof MigrationRefused)
      throw new CliError(error.code, error.message, {
        exitCode: busy(error.code) ? exitCodes.busy : conflict(error.code) ? exitCodes.conflict : exitCodes.usage,
        retry: busy(error.code) ? "wait" : "inspect_first",
        writeOutcome: "not_applied",
      });
    if (error instanceof CliError) throw error;
    throw new CliError("STORE_UNREADABLE", `Migration failed before writing the store: ${errorMessage(error)}`);
  }
}
