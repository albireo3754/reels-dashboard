import { ACCEPTED_MISSING_RUNS_META } from "../../shared/lib/store/unified-store";

export type MigrationMode = "dry-run" | "apply" | "verify";

/** Why a record could not be tied to a card. */
export interface LinkFailure {
  kind: "run" | "form" | "blog-reference" | "legacy-blog-project";
  id: string;
  /** The project id the record named, if any. */
  projectId: string | null;
  reason: string;
}

export interface MigrationReport {
  mode: MigrationMode;
  storeFile: string;
  /** `created`: a new store; `unchanged`: an earlier apply already wrote exactly this. */
  result: "planned" | "created" | "unchanged" | "verified" | "mismatch";
  backup: string | null;
  sources: Record<string, "read" | "missing">;
  counts: {
    projects: number;
    publications: number;
    outputs: number;
    blogProjects: number;
    runs: number;
    runsLinked: number;
    runsInferred: number;
    runsLinkedByFlag: number;
    runsUnlinked: number;
    runsMissing: number;
    forms: number;
    blogReferences: number;
    legacyBlogProjects: number;
  };
  linkFailures: LinkFailure[];
  /** Runs tied to a card by their workspace instead of their own projectId. */
  inferredLinks: { runId: string; projectId: string }[];
  /**
   * Runs listed in runs.sqlite whose engine state (checkpoint) cannot be read. Apply and verify
   * fail while one is not accepted with `--accept-missing-run`.
   */
  missingRuns: { runId: string; reason: string; accepted: boolean }[];
  /** Source fields the store could not keep as written (apply refuses while any is listed). */
  unpreservable: string[];
  /** verify only: differences between the sources and the store. */
  mismatches: string[];
}

export interface MigrateOptions {
  mode: MigrationMode;
  /** App profile folder (holds dashboard.json; gets reels.sqlite). */
  profile: string;
  /** Workflow data folder (runs.sqlite, checkpoints.sqlite). */
  workflowRoot: string;
  /**
   * `--link runId=projectId`: explicit owners for runs that name no existing card. Apply keeps
   * them in the store, and verify reuses them when none are given.
   */
  links?: Record<string, string>;
  /** `--accept-missing-run <runId>`: runs listed without readable engine state that may be left out. */
  acceptMissingRuns?: string[];
  /** Test seams. */
  isAlive?: (pid: number) => boolean;
  now?: () => Date;
}

export class MigrationRefused extends Error {
  constructor(
    readonly code:
      | "APP_RUNNING"
      | "MIGRATION_RUNNING"
      | "STORE_DIVERGED"
      | "STORE_MISSING"
      | "UNKNOWN_LINK"
      | "RUNS_MISSING"
      | "UNPRESERVABLE_FIELDS"
      | "SOURCES_CHANGED",
    message: string,
  ) {
    super(message);
  }
}

export const SQLITE_SUFFIXES = ["", "-wal", "-shm"] as const;
export const SOURCE_JSON = ["dashboard.json", "blog-results.json", "blog-projects.json"] as const;
export const SOURCES_META = "migration_sources";
export const LINKS_META = "migration_links";
export const ACCEPTED_META = ACCEPTED_MISSING_RUNS_META;
