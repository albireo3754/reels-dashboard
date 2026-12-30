import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { privateSqliteFile, sqlite } from "./sqlite";
import type { Dashboard } from "../../domain/content/project";
import { knownProjectKeys, validateDashboard } from "../../domain/content/data";
import type { Publication } from "../../domain/content/publications";
import {
  outputChannels,
  type OutputChannel,
  type RunFacts,
  type RunRecord,
} from "../../domain/content/project-progress";
import { applySchema, STORE_FILE } from "./schema";

/** Where the unified store lives for an app profile folder (the folder that held dashboard.json). */
export const storeFileOf = (profile: string) => path.join(profile, STORE_FILE);
/** True once `reels store migrate --apply` (or a fresh install) created the store. */
export const hasStore = (profile: string) => existsSync(storeFileOf(profile));

/** Meta key: the run IDs a migration accepted as unreadable (see store-migrate --accept-missing-run). */
export const ACCEPTED_MISSING_RUNS_META = "migration_accepted_missing_runs";
/**
 * The profile's migration lock: `reels store migrate --apply` holds it from before its writer
 * check until reels.sqlite is in place, and the workflow server refuses to start while it is
 * held (each side writes its own mark first, then checks the other's). Only the migrator takes it.
 */
export const migrationLockOf = (profile: string) => path.join(profile, `${STORE_FILE}.migrate-lock`);
/**
 * The dashboard.json write lock: a LocalStore save holds it for its final check and write, and
 * `reels store migrate --apply` holds it (after the migration lock) until reels.sqlite is in
 * place. A save that finds the migration lock held lets go and waits, so the two never wait on
 * each other, and an ordinary save never looks like a migration to the workflow server.
 */
export const dashboardWriteLockOf = (profile: string) => path.join(profile, "dashboard.json.write-lock");

const pidAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

function lockHolder(file: string, alive: (pid: number) => boolean): number | undefined {
  let pid: number;
  try {
    pid = Number((JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid);
  } catch {
    return undefined;
  }
  return Number.isInteger(pid) && pid > 0 && alive(pid) ? pid : undefined;
}

/** The pid of a live process holding the migration lock, if any. */
export function migrationHolder(profile: string, alive: (pid: number) => boolean = pidAlive): number | undefined {
  return lockHolder(migrationLockOf(profile), alive);
}

/** How long a lock file without a readable pid is taken to be still being written. */
const LOCK_WRITE_WINDOW_MS = 2_000;
const readLockText = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};
const recentlyWritten = (file: string) => {
  try {
    return Date.now() - statSync(file).mtimeMs < LOCK_WRITE_WINDOW_MS;
  } catch {
    return false;
  }
};

type Lock = { release(): void } | { heldBy: number };

/** A reclaim guard older than this was left by a reclaimer that died; a reclaim takes milliseconds. */
const RECLAIM_GUARD_STALE_MS = 10_000;
/**
 * Removes an abandoned lock file under `<file>.reclaim`, if the file still has the content that
 * was judged abandoned. Without the guard (another reclaimer has it) it does nothing; the caller
 * judges the lock again. A guard left behind is never removed automatically: deleting it cannot
 * be told apart from deleting a reclaimer's fresh guard, so it is reported instead.
 */
function reclaim(file: string, judged: string, read: (file: string) => string | undefined) {
  const guard = `${file}.reclaim`;
  try {
    writeFileSync(guard, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    let age = 0;
    try {
      age = Date.now() - statSync(guard).mtimeMs;
    } catch {
      return; // gone already: judge again
    }
    if (age > RECLAIM_GUARD_STALE_MS)
      throw new Error(
        `LOCK_GUARD_STALE: ${guard}가 남아 있어요. 실행 중인 reels·앱 프로세스가 없는지 확인한 뒤 이 파일을 지우고 다시 시도해주세요.`,
      );
    return;
  }
  try {
    if (read(file) === judged) rmSync(file, { force: true });
  } finally {
    rmSync(guard, { force: true });
  }
}

/** Takes the profile's migration lock (see migrationLockOf and acquireLockFile). */
export function acquireMigrationLock(
  profile: string,
  alive: (pid: number) => boolean = pidAlive,
  read: (file: string) => string | undefined = readLockText,
): Lock {
  return acquireLockFile(migrationLockOf(profile), alive, read);
}

/** Takes the profile's dashboard.json write lock (see dashboardWriteLockOf and acquireLockFile). */
export function acquireDashboardWriteLock(profile: string, alive: (pid: number) => boolean = pidAlive): Lock {
  return acquireLockFile(dashboardWriteLockOf(profile), alive, readLockText);
}

/**
 * Takes a pid lock file for this process. Returns the live holder's pid instead when another
 * process has it; a lock left by a dead process is replaced.
 *
 * The holder and the "still being written" state are judged from one read of the file. An
 * abandoned lock is removed only by a reclaimer holding `<file>.reclaim` (created with wx), and
 * only if the file still has the content judged abandoned. Nobody can replace the lock file
 * while it exists except through that guard, so a second reclaimer cannot slip a fresh lock in
 * between the check and the removal. `read` exists for tests that interleave other acquirers.
 */
function acquireLockFile(
  file: string,
  alive: (pid: number) => boolean,
  read: (file: string) => string | undefined,
): Lock {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + "\n", {
        flag: "wx",
        mode: 0o600,
      });
      return {
        release: () => {
          if (lockHolder(file, () => true) === process.pid) rmSync(file, { force: true });
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const text = read(file);
      if (text === undefined) continue; // released meanwhile: try to create it again
      let pid = Number.NaN;
      try {
        pid = Number((JSON.parse(text) as { pid?: unknown }).pid);
      } catch {
        // No pid yet: the holder may be between creating the file and writing it.
      }
      if (Number.isInteger(pid) && pid > 0) {
        if (alive(pid)) return { heldBy: pid };
      } else if (recentlyWritten(file)) return { heldBy: -1 };
      // Abandoned (dead holder, or unreadable for longer than a write takes).
      reclaim(file, text, read);
    }
  }
  return { heldBy: lockHolder(file, alive) ?? -1 };
}

/** What still needs an output after its run was relabelled. */
export type OutputNeed = "publication" | "registered" | "other-runs";

export interface OutputRecord {
  projectId: string;
  channel: OutputChannel;
  /** The card's posting record for this channel; null while only work (a run) exists. */
  publication: Publication | null;
  /** The card is registered for this channel (a manuscript, the old blog registry); see schema v2. */
  registered: boolean;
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
/** Top-level card fields this build does not know; the store keeps them as written. */
export function unknownProjectFields(card: unknown): Record<string, unknown> {
  if (!card || typeof card !== "object" || Array.isArray(card)) return {};
  return Object.fromEntries(Object.entries(card).filter(([key]) => !knownProjectKeys.has(key)));
}
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));

function runOf(row: Row): RunRecord {
  return {
    runId: String(row.id),
    projectId: str(row.project_id),
    channel: str(row.channel) as OutputChannel | null,
    origin: row.origin as RunRecord["origin"],
    title: String(row.title),
    definition: str(row.definition),
    definitionId: str(row.definition_id),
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
    r.title, r.definition, r.definitionId, r.definitionTitle, r.status, r.stage, r.stepId,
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
    privateSqliteFile(file);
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

  /** Open transactions on this connection (a nested call joins the outer one). */
  private depth = 0;

  /**
   * Runs `fn` in one write transaction. `fn` must be synchronous. Called inside another
   * transaction (read or write) it joins that one; a read transaction cannot be upgraded, so
   * writes must start from the outermost call.
   */
  transaction<T>(fn: () => T): T {
    return this.within("BEGIN IMMEDIATE", fn);
  }

  /**
   * Runs `fn` as one read transaction: every SELECT inside sees the same committed snapshot,
   * so values read by several queries (cards, their outputs, the revision) belong together.
   */
  read<T>(fn: () => T): T {
    return this.within("BEGIN DEFERRED", fn);
  }

  private within<T>(begin: string, fn: () => T): T {
    if (this.depth > 0) return fn();
    this.db.exec(begin);
    this.depth++;
    try {
      const result = fn();
      this.depth--;
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.depth = 0;
      if (this.db.isOpen) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Runs `reels store migrate --accept-missing-run` left out: listed in runs.sqlite, no engine state. */
  acceptedMissingRuns(): Set<string> {
    const value = this.meta(ACCEPTED_MISSING_RUNS_META);
    return new Set(value === undefined ? [] : (JSON.parse(value) as string[]));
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

  /**
   * The cards in board order as stored, each card's publications rebuilt from its outputs.
   * Unknown fields (written by a newer build, or kept from dashboard.json) are included.
   * One read transaction, so the cards, their outputs and the revision are one snapshot.
   */
  storedDashboard(): { projects: Record<string, unknown>[]; updatedAt: string } {
    return this.read(() => {
      const publications = new Map<string, Publication[]>();
      for (const row of this.db
        .prepare("SELECT project_id, publication FROM outputs WHERE publication IS NOT NULL ORDER BY project_id, position")
        .all() as Row[]) {
        const id = String(row.project_id);
        publications.set(id, [...(publications.get(id) ?? []), JSON.parse(String(row.publication))]);
      }
      const projects = (this.db.prepare("SELECT id, data FROM projects ORDER BY position").all() as Row[]).map((row) => {
        const project = JSON.parse(String(row.data)) as Record<string, unknown>;
        if ("publications" in project) project.publications = publications.get(String(row.id)) ?? [];
        return project;
      });
      return { projects, updatedAt: this.dashboardUpdatedAt() };
    });
  }

  /** The cards in board order, in the app's strict shape (unknown fields left out). */
  dashboard(): Dashboard {
    const { projects, updatedAt } = this.storedDashboard();
    return validateDashboard({ schemaVersion: 1, projects, updatedAt });
  }

  projectExists(id: string) {
    return !!this.db.prepare("SELECT 1 FROM projects WHERE id=?").get(id);
  }

  /**
   * Replaces the cards with `next` inside the caller's transaction and returns what was stored.
   * Rows that did not change are not rewritten. A removed card takes its outputs with it; its
   * runs stay, unlinked. Top-level fields this build does not know are kept: those given in
   * `next` (the migration passes the source cards as read) and those already stored for the card.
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
    const rows = this.db.prepare("SELECT id, position, data FROM projects").all() as Row[];
    const existing = new Map(rows.map((r) => [String(r.id), `${r.position}\u0000${r.data}`]));
    const storedExtras = new Map(rows.map((r) => [String(r.id), unknownProjectFields(JSON.parse(String(r.data)))]));
    const upsert = this.db.prepare(
      `INSERT INTO projects(id,position,kind,title,stage,date,data) VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET position=excluded.position, kind=excluded.kind, title=excluded.title,
         stage=excluded.stage, date=excluded.date, data=excluded.data`,
    );
    const keep = new Set<string>();
    valid.projects.forEach((project, position) => {
      keep.add(project.id);
      const extras = { ...storedExtras.get(project.id), ...unknownProjectFields(next.projects[position]) };
      const data = JSON.stringify({
        ...("publications" in project ? { ...project, publications: null } : project),
        ...extras,
      });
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
        for (const run of this.runs({ projectId: id })) this.moveRun(run, to, run.channel!, now);
        for (const output of this.outputs(id))
          if (output.registered) this.ensureOutput(to, output.channel, now, { register: true });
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
    this.pruneOutputs(projectId);
  }

  /** An unregistered output with neither a posting record nor work is gone with its publication. */
  private pruneOutputs(projectId: string) {
    this.db
      .prepare(
        `DELETE FROM outputs WHERE project_id=? AND publication IS NULL AND registered=0 AND NOT EXISTS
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
      registered: Number(r.registered) === 1,
      createdAt: String(r.created_at),
    }));
  }

  /**
   * Makes sure the card has an output for `channel`; the card must exist. `register` marks it
   * as registered (schema v2): it then outlives its publication and runs until released.
   */
  ensureOutput(
    projectId: string,
    channel: OutputChannel,
    at = new Date().toISOString(),
    options: { register?: boolean } = {},
  ) {
    if (!outputChannels.includes(channel)) throw new Error(`Unknown output channel: ${channel}`);
    if (!this.projectExists(projectId))
      throw new Error(`PROJECT_NOT_FOUND: 콘텐츠 카드 ${projectId}가 없어요.`);
    if (options.register)
      this.db
        .prepare(
          `INSERT INTO outputs(project_id,channel,created_at,registered) VALUES(?,?,?,1)
           ON CONFLICT(project_id,channel) DO UPDATE SET registered=1 WHERE registered=0`,
        )
        .run(projectId, channel, at);
    else
      this.db
        .prepare("INSERT OR IGNORE INTO outputs(project_id,channel,created_at) VALUES(?,?,?)")
        .run(projectId, channel, at);
  }

  /** Registers the card for `channel` (for example a newly linked blog manuscript). */
  registerOutput(projectId: string, channel: OutputChannel, at = new Date().toISOString()) {
    this.transaction(() => this.ensureOutput(projectId, channel, at, { register: true }));
  }

  /** The explicit end of a registration; the output stays while a posting record or run needs it. */
  releaseOutput(projectId: string, channel: OutputChannel) {
    this.transaction(() => {
      this.db.prepare("UPDATE outputs SET registered=0 WHERE project_id=? AND channel=?").run(projectId, channel);
      this.pruneOutputs(projectId);
    });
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
    if (record.projectId) this.ensureOutput(record.projectId, record.channel!, record.createdAt);
    this.db
      .prepare(
        `INSERT INTO workflow_runs(id,project_id,channel,origin,title,definition,definition_id,definition_title,status,stage,
           step_id,step_title,waiting_on,blocked_reason,workspace,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET project_id=excluded.project_id, channel=excluded.channel, origin=excluded.origin,
           title=excluded.title, definition=excluded.definition, definition_id=excluded.definition_id,
           definition_title=excluded.definition_title,
           status=excluded.status, stage=excluded.stage, step_id=excluded.step_id, step_title=excluded.step_title,
           waiting_on=excluded.waiting_on, blocked_reason=excluded.blocked_reason, workspace=excluded.workspace,
           created_at=excluded.created_at, updated_at=excluded.updated_at`,
      )
      .run(
        record.runId, record.projectId, record.projectId ? record.channel : null, record.origin,
        record.title, record.definition, record.definitionId, record.definitionTitle, record.status, record.stage, record.stepId,
        record.stepTitle, record.waitingOn, record.blockedReason, record.workspace, record.createdAt, record.updatedAt,
      );
  }

  /** The card that owns a run, as recorded here (null: unlinked; undefined: not recorded). */
  runOwner(runId: string): string | null | undefined {
    const row = this.db.prepare("SELECT project_id FROM workflow_runs WHERE id=?").get(runId) as Row | undefined;
    return row ? str(row.project_id) : undefined;
  }

  /**
   * Ties a run to a card (fixing a migrated run without one, or moving it). A linked run keeps
   * its channel. An unlinked one has none left, so the caller says what the run made.
   */
  linkRun(runId: string, projectId: string, channel?: OutputChannel) {
    return this.transaction(() => {
      const run = this.run(runId);
      if (!run) throw new Error(`RUN_NOT_FOUND: ${runId}`);
      if (!this.projectExists(projectId))
        throw new Error(`PROJECT_NOT_FOUND: 콘텐츠 카드 ${projectId}가 없어요.`);
      if (run.channel && channel && run.channel !== channel)
        throw new Error(`TARGET_MISMATCH: ${runId} is a ${run.channel} run, not ${channel}.`);
      const kept = run.channel ?? channel;
      if (!kept) throw new Error(`TARGET_REQUIRED: ${runId} is not tied to a card, so its target is not recorded.`);
      this.moveRun(run, projectId, kept, new Date().toISOString());
      return this.run(runId)!;
    });
  }

  /**
   * Corrects what a run made. The card's old output goes when nothing else needs it;
   * `previousKept` says what still does.
   */
  relabelRun(runId: string, channel: OutputChannel) {
    return this.transaction(() => {
      const run = this.run(runId);
      if (!run) throw new Error(`RUN_NOT_FOUND: ${runId}`);
      if (!run.projectId || !run.channel) throw new Error(`RUN_UNLINKED: ${runId} is not tied to a card.`);
      const { projectId, channel: previous } = run;
      if (previous === channel) return { run, previous, previousKept: [] as OutputNeed[] };
      this.moveRun(run, projectId, channel, new Date().toISOString());
      this.pruneOutputs(projectId);
      const left = this.outputs(projectId).find((o) => o.channel === previous);
      const previousKept: OutputNeed[] = left
        ? [
            ...(left.publication ? (["publication"] as const) : []),
            ...(left.registered ? (["registered"] as const) : []),
            ...(this.runs({ projectId }).some((r) => r.channel === previous) ? (["other-runs"] as const) : []),
          ]
        : [];
      return { run: this.run(runId)!, previous, previousKept };
    });
  }

  /**
   * Moves a run to another card together with its workflow forms, so the card's form search
   * and the runtime's context agree with the run's owner. Only the form's `projectId` changes;
   * answers, revision and the form snapshot are kept. Call inside a transaction.
   */
  private moveRun(run: RunRecord, projectId: string, channel: OutputChannel, now: string) {
    this.ensureOutput(projectId, channel, now);
    this.db.prepare("UPDATE workflow_runs SET project_id=?, channel=? WHERE id=?").run(projectId, channel, run.runId);
    this.alignRunForms(run.runId, projectId);
    if (run.projectId && run.projectId !== projectId) this.pruneOutputs(run.projectId);
  }

  /** Gives the forms of a run (its own record and any form bound to it) the run's card. */
  alignRunForms(runId: string, projectId: string) {
    this.db
      .prepare(
        `UPDATE experience_records SET data=json_set(data,'$.projectId',?)
         WHERE (run_id=? OR json_extract(data,'$.workflowRunId')=?)
           AND json_type(data,'$.formId') IS NOT NULL
           AND coalesce(json_extract(data,'$.projectId'),'') IS NOT ?`,
      )
      .run(projectId, runId, runId, projectId);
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
