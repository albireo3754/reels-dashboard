import os from "node:os";
import path from "node:path";
import { errorMessage } from "../../../shared/lib/errors";
import { StoreUnreadable } from "../../../backend/storage/local-store";
import { profileStore, storeFileOf, type UnifiedStore } from "../../../backend/storage/unified-store";
import { SCHEMA_VERSION, schemaVersionOf } from "../../../backend/storage/schema";
import { projectProgress } from "../../../domain/content/project-progress";
import {
  channelOfTarget,
  outputTargetList,
  outputTargetSchema,
  targetOfChannel,
  type OutputTarget,
} from "../../../domain/workflow/output-targets";
import { actionOf, type CommandRecord } from "../command";
import { CliError, exitCodes } from "../outcome";
import { profileRoot } from "../status";
import { localPath, type CliIO } from "../tool-input";
import { storeFailure } from "./store-failure";
import { migrateStore, MigrationRefused, type MigrationMode } from "../../../backend/migration/store-migrate";

type StoreContext = { root: string; io: CliIO };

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
    if (!match) throw new CliError("USAGE", `--link must be <runId>=<projectId>: ${value}`);
    links[match[1]] = match[2];
  }
  return links;
}

const busy = (code: MigrationRefused["code"]) => code === "APP_RUNNING" || code === "MIGRATION_RUNNING" || code === "SOURCES_CHANGED";
const conflict = (code: MigrationRefused["code"]) =>
  code === "STORE_DIVERGED" || code === "RUNS_MISSING" || code === "UNPRESERVABLE_FIELDS";

const missing = (message: string) =>
  new CliError("STORE_MISSING", message, {
    exitCode: exitCodes.usage,
    retry: "fix_input",
    writeOutcome: "not_applied",
    // Whether to create the store is the user's decision; the dry run shows what it would hold.
    next: ["reels store migrate --dry-run"],
  });

/** SQLITE_BUSY and SQLITE_LOCKED: another process is writing the same file. */
const locked = (error: unknown) => [5, 6].includes(Number((error as { errcode?: unknown } | null)?.errcode) & 0xff);

/** The profile's store, or undefined when it has none. A file that cannot be opened is not a CLI bug. */
function useStore<Result>(root: string, use: (store: UnifiedStore | undefined) => Result): Result {
  try {
    return use(profileStore(root));
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (locked(error)) throw new CliError("STORE_BUSY", "Another process is writing the unified store.");
    throw storeFailure(new StoreUnreadable(storeFileOf(root), error));
  }
}

function status(root: string) {
  return useStore(root, (store) => {
    if (!store)
      return { storeFile: storeFileOf(root), unified: false, schemaVersion: null, codeSchemaVersion: SCHEMA_VERSION };
    const count = (table: string) =>
      Number((store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
    const runs = store.runs();
    return {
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
    };
  });
}

/** What the store refuses about a run, and the read or command that helps. */
const idSource: Record<string, string> = {
  RUN_NOT_FOUND: "reels store status",
  PROJECT_NOT_FOUND: "reels prepare-media --list",
  TARGET_REQUIRED: "reels help store",
  TARGET_MISMATCH: "reels help store",
  RUN_UNLINKED: "reels help store",
};

const runHints: Record<string, string> = {
  TARGET_REQUIRED: `Pass --target with what the run made: ${outputTargetList}.`,
  TARGET_MISMATCH: "link-run moves a run and keeps its target. relabel-run corrects the target.",
  RUN_UNLINKED: "Tie the run to its card with link-run --target first.",
};

function targetArgument(value: string): OutputTarget {
  const parsed = outputTargetSchema.safeParse(value);
  if (!parsed.success)
    throw new CliError("INVALID_TARGET", `${value} is not an output target. Targets: ${outputTargetList}.`, {
      exitCode: exitCodes.usage,
      retry: "fix_input",
      writeOutcome: "not_applied",
    });
  return parsed.data;
}

function linkRun(root: string, runId: string, projectId: string, target?: string) {
  const channel = target === undefined ? undefined : channelOfTarget(targetArgument(target));
  return changeRun(root, (store) => store.linkRun(runId, projectId, channel));
}

function relabelRun(root: string, runId: string, target: string) {
  const channel = channelOfTarget(targetArgument(target));
  return changeRun(root, (store) => {
    const { run, previous, previousKept } = store.relabelRun(runId, channel);
    return { run, previousTarget: targetOfChannel(previous), target: targetOfChannel(channel), previousKept };
  });
}

function changeRun<T>(root: string, change: (store: UnifiedStore) => T) {
  return useStore(root, (store) => {
    if (!store) throw missing(`${storeFileOf(root)} does not exist, so there is no run to change yet.`);
    try {
      return change(store);
    } catch (error) {
      // Each change is one transaction, so a refusal leaves the store as it was.
      const [, code, message] = /^([A-Z_]+):\s*(.*)$/s.exec(errorMessage(error)) ?? [];
      if (!code || !idSource[code]) throw error;
      throw new CliError(code, code === "RUN_NOT_FOUND" ? `No run has this id: ${message}` : message, {
        exitCode: exitCodes.usage,
        retry: "fix_input",
        writeOutcome: "not_applied",
        next: [idSource[code]],
        ...(runHints[code] ? { hint: runHints[code] } : {}),
      });
    }
  });
}

type MigrateOptions = {
  "dry-run"?: boolean;
  apply?: boolean;
  verify?: boolean;
  link?: string[];
  "accept-missing-run"?: string[];
  "workflow-data"?: string;
};

async function migrate({ root, io }: StoreContext, options: MigrateOptions) {
  const modes = (["dry-run", "apply", "verify"] as const).filter((m) => options[m]);
  if (modes.length !== 1) throw new CliError("USAGE", "Choose exactly one of --dry-run, --apply, --verify.");
  const mode: MigrationMode = modes[0];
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
    if (error instanceof MigrationRefused && error.code === "STORE_MISSING")
      throw missing(`${storeFileOf(root)} does not exist, so there is nothing to verify yet.`);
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

const action = actionOf<StoreContext>();
export const store: CommandRecord<StoreContext> = {
  name: "store",
  summary: "Unified store reels.sqlite: migrate, check, tie a run to a card.",
  needsApp: false,
  guide: "store",
  notes: `The unified store (<profile>/reels.sqlite) holds content cards, their channel outputs, workflow
run records, input forms and blog reference folders for the app, MCP, CLI, mobile bridge and
autopilot. See docs/unified-store.md. REELS_USER_DATA selects the profile.`,
  examples: ["reels store status", "reels store migrate --dry-run"],
  context: ({ io }) => ({ root: profileRoot(io), io }),
  actions: {
    migrate: action({
      summary: "Create reels.sqlite from the files used before it, or report or check that.",
      usage: "(--dry-run|--apply|--verify) [--link <runId>=<projectId>]... [--accept-missing-run <runId>]... [--workflow-data <dir>]",
      notes: `Choose exactly one of --dry-run, --apply and --verify. Each refuses while the app or a workflow server
(embedded or npm run start:server) is running for this profile, and while another migration holds its lock.
Apply also refuses source card fields it cannot keep as written (UNPRESERVABLE_FIELDS).`,
      options: {
        "dry-run": { type: "boolean", summary: "Read every source and report what would be written. Writes nothing." },
        apply: {
          type: "boolean",
          summary:
            "Back the sources up to <profile>/store-backups/<time>/, then create reels.sqlite. Sources are never changed or removed. Running it again with the same sources changes nothing; a store that already differs is refused.",
        },
        verify: {
          type: "boolean",
          summary:
            "Compare every stored row and field with a store built from the sources now, and the sources with the hash apply recorded (run right after --apply). Reuses apply's --link and --accept-missing-run when none are given.",
        },
        link: {
          type: "string",
          value: "runId=projectId",
          multiple: true,
          summary: "Owner for a run whose projectId names no card. A run ID that is not in the sources is an error.",
        },
        "accept-missing-run": {
          type: "string",
          value: "runId",
          multiple: true,
          summary:
            "Leave out a run listed in runs.sqlite whose checkpoint cannot be read. Without it such a run fails apply and verify.",
        },
        "workflow-data": {
          type: "string",
          value: "dir",
          summary: "Workflow data folder. Default: REELS_WORKFLOW_DATA or ~/.local/share/reels-dashboard/workflows.",
        },
      },
      readOnly: (values) => !values.apply && (values["dry-run"] === true || values.verify === true),
      examples: ["reels store migrate --dry-run", "reels store migrate --apply && reels store migrate --verify"],
      run: migrate,
    }),
    status: action({
      summary: "Whether the profile uses the store, its schema version, row counts, unlinked runs and each card's run progress.",
      options: {},
      readOnly: true,
      examples: ["reels store status"],
      run: ({ root }) => ({ data: status(root) }),
    }),
    "link-run": action({
      summary: "Tie a run, for example an unlinked migrated one, to a card. Its forms move with it.",
      positionals: [
        { name: "runId", summary: "From .data.unlinkedRuns[] of reels store status." },
        { name: "projectId", summary: "The dashboard card id: reels prepare-media --list." },
      ],
      options: {
        target: {
          type: "string",
          value: "target",
          summary: `What an unlinked run made; a linked run keeps its own. ${outputTargetList}.`,
        },
      },
      readOnly: false,
      examples: [
        "reels store link-run sample-run content:sample",
        "reels store link-run sample-run content:sample --target rosy-blog",
      ],
      run: ({ root }, { target }, [runId, projectId]) => ({ data: linkRun(root, runId, projectId, target) }),
    }),
    "relabel-run": action({
      summary:
        "Correct what a run made. The card leaves the old target unless .data.previousKept names what still needs it.",
      positionals: [
        { name: "runId", summary: "From .data.progress[] of reels store status, or reels workflow list." },
        { name: "target", summary: `${outputTargetList}.` },
      ],
      options: {},
      readOnly: false,
      examples: ["reels store relabel-run sample-run firyoon-youtube"],
      run: ({ root }, _values, [runId, target]) => ({ data: relabelRun(root, runId, target) }),
    }),
  },
};
