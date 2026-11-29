import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { sqlite } from "./sqlite";
import type { Dashboard, Project } from "../../contracts";
import { validateDashboard } from "../../data";
import type { Publication } from "../../publications";
import {
  outputChannels,
  type OutputChannel,
  type RunFacts,
  type RunRecord,
} from "../../project-progress";
import { applySchema, STORE_FILE } from "./schema";

/** Where the unified store lives for an app profile folder (the folder that held dashboard.json). */
export const storeFileOf = (profile: string) => path.join(profile, STORE_FILE);
/** True once `reels store migrate --apply` (or a fresh install) created the store. */
export const hasStore = (profile: string) => existsSync(storeFileOf(profile));

export interface OutputRecord {
  projectId: string;
  channel: OutputChannel;
  /** The card's posting record for this channel; null while only work (a run) exists. */
  publication: Publication | null;
  createdAt: string;
}
export interface BlogReferenceRecord {
  id: string;
  directory: string;
  projectId: string | null;
}

/** The expected dashboard revision no longer matches; reload and retry. Same text as the JSON store. */
export const STALE_DASHBOARD =
  "STALE_DASHBOARD: 현황이 변경됐어요. 다시 조회하고 수정해주세요.";

const DASHBOARD_UPDATED_AT = "dashboard_updated_at";
const EPOCH = "1970-01-01T00:00:00.000Z";

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

function runOf(row: Row): RunRecord {
  return {
    runId: String(row.id),
    projectId: str(row.project_id),
    channel: str(row.channel) as OutputChannel | null,
    origin: row.origin as RunRecord["origin"],
    title: String(row.title),
    definition: str(row.definition),
    definitionTitle: str(row.definition_title),
    status: row.status as RunRecord["status"],
    stage: row.stage as RunRecord["stage"],
    stepId: str(row.step_id),
    stepTitle: str(row.step_title),
    waitingOn: str(row.waiting_on) as RunRecord["waitingOn"],
    blockedReason: str(row.blocked_reason),
    workspace: String(row.workspace),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

const factsKey = (r: RunFacts) =>
  JSON.stringify([
    r.title, r.definition, r.definitionTitle, r.status, r.stage, r.stepId,
    r.stepTitle, r.waitingOn, r.blockedReason, r.workspace,
  ]);

/**
 * The single source of truth shared by the app, MCP, CLI, mobile bridge, autopilot and the
 * workflow runtime: one SQLite file in WAL mode. Every write is one short `BEGIN IMMEDIATE`
 * transaction; each table has one writer role (see docs/unified-store.md).
 */
export class UnifiedStore {
  readonly db: DatabaseSync;
  private constructor(readonly file: string) {
    this.db = new (sqlite().DatabaseSync)(file);
    try {
      this.db.exec("PRAGMA busy_timeout = 5000");
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA synchronous = NORMAL");
      this.db.exec("PRAGMA foreign_keys = ON");
      applySchema(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** Opens an existing store; `create` also makes a new one (only the migration and tests do). */
  static open(file: string, options: { create?: boolean } = {}) {
    if (!options.create && !existsSync(file))
      throw new Error(`STORE_MISSING: ${file}`);
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    return new UnifiedStore(file);
  }

  close() {
    if (this.db.isOpen) this.db.close();
  }

  /** Runs `fn` in one write transaction. `fn` must be synchronous. */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  meta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key=?").get(key) as Row | undefined;
    return row ? String(row.value) : undefined;
  }
  setMeta(key: string, value: string) {
    this.db
      .prepare("INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(key, value);
  }

  // ── projects (cards) and their outputs ───────────────────────────────────────────────

  dashboardUpdatedAt() {
    return this.meta(DASHBOARD_UPDATED_AT) ?? EPOCH;
  }

  /** The cards in board order, with each card's publications rebuilt from its outputs. */
  dashboard(): Dashboard {
    const publications = new Map<string, Publication[]>();
    for (const row of this.db
      .prepare("SELECT project_id, publication FROM outputs WHERE publication IS NOT NULL ORDER BY project_id, position")
      .all() as Row[]) {
      const id = String(row.project_id);
      publications.set(id, [...(publications.get(id) ?? []), JSON.parse(String(row.publication))]);
    }
    const projects = (this.db.prepare("SELECT id, data FROM projects ORDER BY position").all() as Row[]).map((row) => {
      const project = JSON.parse(String(row.data)) as Project;
      if ("publications" in project) project.publications = publications.get(String(row.id)) ?? [];
      return project;
    });
    return validateDashboard({ schemaVersion: 1, projects, updatedAt: this.dashboardUpdatedAt() });
  }

  projectExists(id: string) {
    return !!this.db.prepare("SELECT 1 FROM projects WHERE id=?").get(id);
  }

  /**
   * Replaces the cards with `next` inside the caller's transaction and returns what was stored.
   * Rows that did not change are not rewritten. A removed card takes its outputs with it; its
   * runs stay, unlinked.
   */
  writeDashboard(
    next: Dashboard,
    expectedUpdatedAt?: string,
    /** Migration: keep `next.updatedAt` and stamp new outputs with `at`, so a rerun writes the same bytes. */
    options: { at?: string } = {},
  ): Dashboard {
    const current = this.dashboardUpdatedAt();
    if (expectedUpdatedAt !== undefined && current !== expectedUpdatedAt) throw new Error(STALE_DASHBOARD);
    const valid = validateDashboard(next);
    if (options.at === undefined)
      valid.updatedAt = new Date(Math.max(Date.now(), Date.parse(current) + 1)).toISOString();
    const now = options.at ?? new Date().toISOString();
    const existing = new Map(
      (this.db.prepare("SELECT id, position, data FROM projects").all() as Row[]).map((r) => [
        String(r.id),
        `${r.position}\u0000${r.data}`,
      ]),
    );
    const upsert = this.db.prepare(
      `INSERT INTO projects(id,position,kind,title,stage,date,data) VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET position=excluded.position, kind=excluded.kind, title=excluded.title,
         stage=excluded.stage, date=excluded.date, data=excluded.data`,
    );
    const keep = new Set<string>();
    valid.projects.forEach((project, position) => {
      keep.add(project.id);
      const data = JSON.stringify(
        "publications" in project ? { ...project, publications: null } : project,
      );
      if (existing.get(project.id) !== `${position}\u0000${data}`)
        upsert.run(project.id, position, project.kind ?? "content", project.title, project.stage, project.date, data);
    });
    // A card merged into another (its id is in the survivor's production.mergedIds) hands over
    // its runs and reference folders; any other removed card leaves them unlinked.
    const survivor = new Map(
      valid.projects.flatMap((p) => (p.production?.mergedIds ?? []).map((id) => [id, p.id] as const)),
    );
    const remove = this.db.prepare("DELETE FROM projects WHERE id=?");
    for (const id of existing.keys()) {
      if (keep.has(id)) continue;
      const to = survivor.get(id);
      if (to && to !== id) {
        for (const run of this.runs({ projectId: id })) {
          this.ensureOutput(to, run.channel ?? "blog", now);
          this.db.prepare("UPDATE workflow_runs SET project_id=?, channel=? WHERE id=?").run(to, run.channel ?? "blog", run.runId);
        }
        this.db.prepare("UPDATE blog_references SET project_id=? WHERE project_id=?").run(to, id);
      }
      remove.run(id);
    }
    for (const project of valid.projects) this.writePublications(project.id, project.publications ?? [], now);
    this.setMeta(DASHBOARD_UPDATED_AT, valid.updatedAt);
    return valid;
  }

  private writePublications(projectId: string, list: readonly Publication[], now: string) {
    const current = new Map(
      (this.db.prepare("SELECT channel, position, publication FROM outputs WHERE project_id=?").all(projectId) as Row[]).map(
        (r) => [String(r.channel), `${r.position}\u0000${r.publication}`],
      ),
    );
    const upsert = this.db.prepare(
      `INSERT INTO outputs(project_id,channel,position,status,publication,created_at) VALUES(?,?,?,?,?,?)
       ON CONFLICT(project_id,channel) DO UPDATE SET position=excluded.position, status=excluded.status, publication=excluded.publication`,
    );
    list.forEach((publication, position) => {
      const json = JSON.stringify(publication);
      if (current.get(publication.channel) !== `${position}\u0000${json}`)
        upsert.run(projectId, publication.channel, position, publication.status, json, now);
    });
    const listed = new Set(list.map((p) => p.channel as string));
    const clear = this.db.prepare(
      "UPDATE outputs SET position=NULL, status=NULL, publication=NULL WHERE project_id=? AND channel=?",
    );
    for (const [channel, value] of current)
      if (!listed.has(channel) && !value.endsWith("\u0000null")) clear.run(projectId, channel);
    // An output with neither a posting record nor work is gone with its publication.
    this.db
      .prepare(
        `DELETE FROM outputs WHERE project_id=? AND publication IS NULL AND NOT EXISTS
           (SELECT 1 FROM workflow_runs r WHERE r.project_id=outputs.project_id AND r.channel=outputs.channel)`,
      )
      .run(projectId);
  }

  outputs(projectId?: string): OutputRecord[] {
    const rows = (projectId === undefined
      ? this.db.prepare("SELECT * FROM outputs ORDER BY project_id, channel").all()
      : this.db.prepare("SELECT * FROM outputs WHERE project_id=? ORDER BY channel").all(projectId)) as Row[];
    return rows.map((r) => ({
      projectId: String(r.project_id),
      channel: r.channel as OutputChannel,
      publication: r.publication === null ? null : JSON.parse(String(r.publication)),
      createdAt: String(r.created_at),
    }));
  }

  /** Makes sure the card has an output for `channel`; the card must exist. */
  ensureOutput(projectId: string, channel: OutputChannel, at = new Date().toISOString()) {
    if (!outputChannels.includes(channel)) throw new Error(`Unknown output channel: ${channel}`);
    if (!this.projectExists(projectId))
      throw new Error(`PROJECT_NOT_FOUND: 콘텐츠 카드 ${projectId}가 없어요.`);
    this.db
      .prepare("INSERT OR IGNORE INTO outputs(project_id,channel,created_at) VALUES(?,?,?)")
      .run(projectId, channel, at);
  }

  /** Cards that are blog projects: a blog output (posting record or blog run) exists. */
  blogProjectIds(): Set<string> {
    return new Set(
      (this.db.prepare("SELECT project_id FROM outputs WHERE channel='blog'").all() as Row[]).map((r) =>
        String(r.project_id),
      ),
    );
  }

  // ── workflow runs (written by the workflow runtime only) ─────────────────────────────

  runs(filter: { projectId?: string } = {}): RunRecord[] {
    const rows = (filter.projectId === undefined
      ? this.db.prepare("SELECT * FROM workflow_runs ORDER BY updated_at DESC, id").all()
      : this.db
          .prepare("SELECT * FROM workflow_runs WHERE project_id=? ORDER BY updated_at DESC, id")
          .all(filter.projectId)) as Row[];
    return rows.map(runOf);
  }

  run(runId: string): RunRecord | undefined {
    const row = this.db.prepare("SELECT * FROM workflow_runs WHERE id=?").get(runId) as Row | undefined;
    return row ? runOf(row) : undefined;
  }

  /**
   * The runtime's write after a run changed. A run keeps the card it was first recorded with
   * (ownership lives here, not in engine state); `owner` only applies to a run seen for the
   * first time. Unchanged facts are not rewritten, so `updatedAt` means "the run moved".
   */
  recordRun(facts: RunFacts, owner: { projectId?: string; channel: OutputChannel }, now = new Date().toISOString()) {
    return this.transaction(() => {
      const existing = this.run(facts.runId);
      if (existing && factsKey(existing) === factsKey(facts)) return existing;
      let projectId = existing ? existing.projectId : (owner.projectId ?? null);
      let channel = existing ? existing.channel : owner.channel;
      if (projectId && !this.projectExists(projectId)) projectId = null;
      if (projectId) this.ensureOutput(projectId, channel!, now);
      else channel = null;
      this.writeRun({
        ...facts,
        projectId,
        channel,
        origin: existing?.origin ?? "runtime",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      return this.run(facts.runId)!;
    });
  }

  /** Writes a whole record (migration). Call inside a transaction. */
  writeRun(record: RunRecord) {
    if (record.projectId) this.ensureOutput(record.projectId, record.channel ?? "blog", record.createdAt);
    this.db
      .prepare(
        `INSERT INTO workflow_runs(id,project_id,channel,origin,title,definition,definition_title,status,stage,step_id,
           step_title,waiting_on,blocked_reason,workspace,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id, channel=excluded.channel, origin=excluded.origin,
           title=excluded.title, definition=excluded.definition, definition_title=excluded.definition_title,
           status=excluded.status, stage=excluded.stage, step_id=excluded.step_id, step_title=excluded.step_title,
           waiting_on=excluded.waiting_on, blocked_reason=excluded.blocked_reason, workspace=excluded.workspace,
           created_at=excluded.created_at, updated_at=excluded.updated_at`,
      )
      .run(
        record.runId, record.projectId, record.projectId ? (record.channel ?? "blog") : null, record.origin,
        record.title, record.definition, record.definitionTitle, record.status, record.stage, record.stepId,
        record.stepTitle, record.waitingOn, record.blockedReason, record.workspace, record.createdAt, record.updatedAt,
      );
  }

  /** Ties a run to a card (fixing a migrated run without one, or moving it). */
  linkRun(runId: string, projectId: string) {
    return this.transaction(() => {
      const run = this.run(runId);
      if (!run) throw new Error(`RUN_NOT_FOUND: ${runId}`);
      const channel = run.channel ?? "blog";
      this.ensureOutput(projectId, channel);
      this.db.prepare("UPDATE workflow_runs SET project_id=?, channel=? WHERE id=?").run(projectId, channel, runId);
      return this.run(runId)!;
    });
  }

    /** Every row of every table in a fixed order: two stores with equal digests hold the same data. */
  digest(): string {
    const tables = ["meta", "projects", "outputs", "workflow_runs", "experience_records", "blog_references"];
    return JSON.stringify(
      tables.map((t) => [t, this.db.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all()]),
    );
  }

  // ── blog reference folders (former blog-results.json) ────────────────────────────────

  blogReferences(): BlogReferenceRecord[] {
    return (this.db.prepare("SELECT id, directory, project_id FROM blog_references ORDER BY position").all() as Row[]).map(
      (r) => ({ id: String(r.id), directory: String(r.directory), projectId: str(r.project_id) }),
    );
  }

  /** Replaces the reference list in order. Call inside a transaction. */
  writeBlogReferences(list: readonly BlogReferenceRecord[]) {
    this.db.exec("DELETE FROM blog_references");
    const insert = this.db.prepare("INSERT INTO blog_references(id,directory,position,project_id) VALUES(?,?,?,?)");
    list.forEach((r, i) =>
      insert.run(r.id, r.directory, i, r.projectId && this.projectExists(r.projectId) ? r.projectId : null),
    );
  }
}

const shared = new Map<string, UnifiedStore>();

/**
 * One connection per store file per process. The JSON-era code made a new LocalStore for every
 * request; they all share this handle. Returns undefined when the profile has no store yet.
 */
export function profileStore(profile: string): UnifiedStore | undefined {
  const file = path.resolve(storeFileOf(profile));
  const open = shared.get(file);
  if (open?.db.isOpen && existsSync(file)) return open;
  shared.delete(file);
  if (!existsSync(file)) return undefined;
  const store = UnifiedStore.open(file);
  shared.set(file, store);
  return store;
}

/** Closes the process-wide handles (tests, and before the migrator replaces a file). */
export function closeProfileStores() {
  for (const store of shared.values()) store.close();
  shared.clear();
}
