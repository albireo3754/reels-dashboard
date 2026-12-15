import type { DatabaseSync } from "node:sqlite";

/** The unified store file inside the app profile (the folder that used to hold dashboard.json). */
export const STORE_FILE = "reels.sqlite";

/** `PRAGMA user_version` this build writes. Each entry of `steps` moves the file up one version. */
export const SCHEMA_VERSION = 3;

/**
 * Schema steps, oldest first. Never edit a released step: append a new one and bump
 * SCHEMA_VERSION. A step runs inside one write transaction together with its version bump.
 *
 * v1
 * - projects: one row per content card. `data` is the card JSON; its `publications` value is
 *   replaced by null (the key stays, so key order and presence survive) and the entries live
 *   in `outputs`. `position` is the board order.
 * - outputs: one row per (card, channel). `publication` is the card's posting record for
 *   that channel (the former Project.publications entry). A row without a publication exists
 *   while a workflow run belongs to that channel.
 * - workflow_runs: the public record of each workflow run, written only by the workflow
 *   runtime (single writer). Engine state stays in the workflow data folder.
 * - experience_records: input forms and answers (same layout the runtime used in runs.sqlite).
 * - blog_references: reference extraction folders (former blog-results.json), optionally
 *   tied to a card.
 *
 * v2
 * - outputs.registered: 1 when the output exists because the card was registered for that
 *   channel (a linked blog manuscript, the former blog-projects.json, an explicit registration),
 *   not only because of a posting record or a run. Such an output survives losing its
 *   publication and its runs; only an explicit release (UnifiedStore.releaseOutput) or deleting
 *   the card removes it.
 *
 * v3
 * - workflow_runs.definition_id: the `id` of the definition stored in the run, so a run of a
 *   shared definition file (`…/workflows/blog-v3.yaml`) is recognized like a built-in one.
 *   Built-in rows are filled here; the workflow runtime rewrites every record when it opens,
 *   which fills the rest.
 */
const steps: readonly string[] = [
  `
  CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    stage TEXT NOT NULL,
    date TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data))
  ) STRICT;
  CREATE TABLE outputs (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE ON UPDATE CASCADE,
    channel TEXT NOT NULL,
    position INTEGER,
    status TEXT,
    publication TEXT CHECK (publication IS NULL OR json_valid(publication)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, channel),
    CHECK ((publication IS NULL) = (position IS NULL))
  ) STRICT;
  CREATE TABLE workflow_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT,
    channel TEXT,
    origin TEXT NOT NULL CHECK (origin IN ('runtime', 'migration')),
    title TEXT NOT NULL,
    definition TEXT,
    definition_title TEXT,
    status TEXT NOT NULL,
    stage TEXT NOT NULL,
    step_id TEXT,
    step_title TEXT,
    waiting_on TEXT,
    blocked_reason TEXT,
    workspace TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK ((project_id IS NULL) = (channel IS NULL)),
    FOREIGN KEY (project_id, channel) REFERENCES outputs(project_id, channel)
      ON DELETE SET NULL ON UPDATE CASCADE
  ) STRICT;
  CREATE INDEX workflow_runs_project ON workflow_runs(project_id, updated_at);
  CREATE TABLE experience_records (
    run_id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    project_id TEXT GENERATED ALWAYS AS (nullif(json_extract(data, '$.projectId'), '')) VIRTUAL
  );
  CREATE INDEX experience_records_project ON experience_records(project_id);
  CREATE TABLE blog_references (
    id TEXT PRIMARY KEY,
    directory TEXT NOT NULL,
    position INTEGER NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL ON UPDATE CASCADE
  ) STRICT;
  `,
  `
  ALTER TABLE outputs ADD COLUMN registered INTEGER NOT NULL DEFAULT 0 CHECK (registered IN (0, 1));
  `,
  `
  ALTER TABLE workflow_runs ADD COLUMN definition_id TEXT;
  UPDATE workflow_runs SET definition_id = substr(definition, 9) WHERE definition LIKE 'builtin:%';
  `,
];

/** The file was written by a newer build; this build must not read or write it. */
export class StoreTooNew extends Error {
  constructor(readonly found: number) {
    super(
      `STORE_TOO_NEW: 통합 저장소 스키마 v${found}은 이 앱(v${SCHEMA_VERSION})보다 새로워요. 앱을 업데이트해주세요.`,
    );
  }
}

const version = (db: DatabaseSync) =>
  (db.prepare("PRAGMA user_version").get() as { user_version: number })
    .user_version;

/** Brings the file up to SCHEMA_VERSION. Safe when several processes open it at once. */
export function applySchema(db: DatabaseSync) {
  if (version(db) > SCHEMA_VERSION) throw new StoreTooNew(version(db));
  while (version(db) < SCHEMA_VERSION) {
    db.exec("BEGIN IMMEDIATE");
    try {
      // Re-read under the write lock: another process may have upgraded meanwhile.
      const current = version(db);
      if (current < SCHEMA_VERSION) {
        db.exec(steps[current]);
        db.exec(`PRAGMA user_version = ${current + 1}`);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

export const schemaVersionOf = version;
