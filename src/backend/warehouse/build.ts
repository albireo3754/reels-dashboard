import { readAgentRuns } from "./readers/agent-runs";
import { readAgy } from "./readers/agy";
import {
  basicRun,
  failureRecord,
  persistAgentResults,
  indexAgentDocuments,
} from "./agent-records";
import {
  replayAgentJournal,
  verifyAgentJournalPrefix,
  readAgentJournal,
} from "./agent-journal";
import { redact } from "./redact";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DDL, SCHEMA_VERSION } from "./schema";
import { VIEWS } from "./views";
import { seedCatalog, refreshCatalogExamples, shadow } from "./catalog";
import {
  sqlite,
  readOnly,
  insert,
  meta,
  setMeta,
  rows,
  version,
} from "./sqlite";
import { validatePaths, sourcesPath, journalPath, noLinks } from "./paths";
import { lock } from "./lock";
import { hash } from "./identity";
import {
  fail,
  WarehouseError,
  type BuildOptions,
  type DB,
  type Row,
  type SourceOptions,
  type UsageEvent,
} from "./types";
import { readReels, type ProjectContext } from "./readers/reels";
import { readLake } from "./readers/lake";
import { readReferences, applyReference, document } from "./readers/references";
import { readClaude } from "./readers/claude";
import { readCodex } from "./readers/codex";
import { readCredits } from "./readers/credits";
import { aggregateUsage } from "./usage";
import { readJournal } from "./reference-journal";
import { safeWarehouseErrorDetail } from "./diagnostics";
import { CURRENT_SEMANTICS_REVISION, readWarehouseCoverage } from "./coverage";
export const sourceKeys = [
  "reelsDb",
  "lakeDb",
  "refsDir",
  "claudeDir",
  "codexDir",
  "creditsFile",
  "agyDir",
  "agentRunsDirs",
] as const;
export function sourceOptions(options: BuildOptions): SourceOptions {
  let saved: SourceOptions = {};
  if (fs.existsSync(options.dbPath)) {
    const db = readOnly(options.dbPath);
    try {
      if (version(db) > SCHEMA_VERSION)
        fail(
          "SCHEMA_VERSION",
          "Warehouse is newer than this CLI; update the CLI.",
          "mismatch",
        );
      verifyJournalPrefix(db, options.dbPath);
      verifyAgentJournalPrefix(db, options.dbPath);
      saved = JSON.parse(meta(db, "source_options") ?? "{}");
    } finally {
      db.close();
    }
  }
  const config = path.join(sourcesPath(options.dbPath), "config.json");
  if (fs.existsSync(config)) {
    noLinks(config);
    saved = { ...saved, ...JSON.parse(fs.readFileSync(config, "utf8")) };
  }
  const result: SourceOptions = {};
  for (const key of sourceKeys) {
    const value =
      options[key] !== undefined
        ? options[key]
        : saved[key] !== undefined
          ? saved[key]
          : key === "reelsDb"
            ? path.join(options.profileRoot, "reels.sqlite")
            : null;
    if (key === "agentRunsDirs") {
      if (
        value !== null &&
        (!Array.isArray(value) ||
          !value.every((v) => typeof v === "string" && v.length))
      )
        fail(
          "INVALID_SOURCE",
          "Agent run roots must be an array of paths or null.",
        );
      result.agentRunsDirs = value
        ? [...new Set((value as string[]).map((v) => path.resolve(v)))]
        : null;
      continue;
    }
    if (value !== null && typeof value !== "string")
      fail(
        "INVALID_SOURCE",
        "Source configuration must contain paths or null.",
      );
    result[key] = value ? path.resolve(value as string) : null;
  }
  return result;
}
/** Called only while holding the writer lock. Never follow links. */
export function cleanupTemps(dbPath: string) {
  const prefix = `.${path.basename(dbPath)}-`;
  for (const name of fs.readdirSync(path.dirname(dbPath))) {
    if (!name.startsWith(prefix)) continue;
    const rest = name.slice(prefix.length);
    if (!/^[0-9a-f-]{36}\.tmp(?:-(?:journal|wal|shm))?$/.test(rest)) continue;
    const file = path.join(path.dirname(dbPath), name);
    if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
  }
}
export function newTemp(dbPath: string) {
  const temp = path.join(
    path.dirname(dbPath),
    `.${path.basename(dbPath)}-${randomUUID()}.tmp`,
  );
  fs.closeSync(fs.openSync(temp, "wx", 0o600));
  return temp;
}
export function createDatabase(temp: string) {
  const db = new (sqlite().DatabaseSync)(temp, { allowExtension: false });
  db.exec(
    "PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;",
  );
  db.exec(DDL);
  db.exec(VIEWS);
  seedCatalog(db);
  return db;
}
export function validateDatabase(db: DB) {
  refreshCatalogExamples(db);
  db.exec(
    "INSERT INTO unstructured_docs_fts(unstructured_docs_fts) VALUES('rebuild'); INSERT INTO unstructured_docs_fts(unstructured_docs_fts,rank) VALUES('integrity-check',1)",
  );
  if (
    db.prepare("PRAGMA foreign_key_check").all().length ||
    db.prepare("PRAGMA integrity_check").get()!.integrity_check !== "ok"
  )
    fail("BUILD_INTEGRITY", "Warehouse integrity validation failed.", "mismatch");
  const objects = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'",
    )
    .all()
    .map((r) => String(r.name))
    .filter((n) => !shadow(n));
  const tables = rows(db, "agents_tables");
  if (
    objects.length !== tables.length ||
    objects.some((n) => !tables.some((t) => t.table_name === n))
  )
    fail("CATALOG_INCOMPLETE", "Warehouse catalog is incomplete.", "mismatch");
  for (const name of objects) {
    const cols = db.prepare(`PRAGMA table_xinfo("${name}")`).all();
    if (
      cols.length !==
      Number(
        db
          .prepare("SELECT count(*) n FROM agents_columns WHERE table_name=?")
          .get(name)!.n,
      )
    )
      fail("CATALOG_INCOMPLETE", "Warehouse column catalog is incomplete.", "mismatch");
  }
  for (const q of rows(db, "agents_queries")) db.prepare(q.sql_template);
  for (const m of rows(db, "agents_metrics"))
    db.prepare(
      `SELECT (${m.formula_sql}) AS value FROM (${m.source_sql}) AS metric_source LIMIT 0`,
    );
  const invalid = db
    .prepare(
      `SELECT 1 FROM unstructured_docs d WHERE
 (entity_type='owned_project' AND NOT EXISTS(SELECT 1 FROM dim_projects p WHERE p.project_id=d.entity_id)) OR
 (entity_type IN ('owned_reel','owned_blog','owned_clip','owned_youtube','owned_content') AND NOT EXISTS(SELECT 1 FROM dim_content_items c WHERE c.content_key=d.entity_id)) OR
 (entity_type IN ('reference_reel','reference_blog') AND NOT EXISTS(SELECT 1 FROM dim_references r WHERE r.ref_id=d.entity_id)) OR
 (entity_type='agent_run' AND NOT EXISTS(SELECT 1 FROM dim_agent_runs r WHERE r.run_key=d.entity_id)) OR
 (entity_type='agent_decision' AND NOT EXISTS(SELECT 1 FROM fact_agent_decisions r WHERE r.decision_id=d.entity_id)) OR
 (entity_type='agent_failure_note' AND NOT EXISTS(SELECT 1 FROM fact_agent_failure_notes r WHERE r.note_id=d.entity_id)) OR
 (entity_type='agent_failure_sig' AND NOT EXISTS(SELECT 1 FROM fact_agent_failures r WHERE r.recurrence_key=d.entity_id)) LIMIT 1`,
    )
    .get();
  if (invalid) fail("DOCUMENT_ENTITY", "Document entity does not exist.", "mismatch");
  if (
    db
      .prepare(
        "SELECT 1 FROM fact_ai_sessions WHERE usage_status='complete' AND (total_tokens IS NULL OR input_equiv_tokens IS NULL) LIMIT 1",
      )
      .get()
  )
    fail("USAGE_INCOMPLETE", "Complete usage is missing components.", "mismatch");
}
export function publishTemp(
  temp: string,
  dbPath: string,
  beforeRename?: () => void,
) {
  const fd = fs.openSync(temp, "r");
  try {
    fs.fsyncSync(fd);
    if ((fs.fstatSync(fd).mode & 0o777) !== 0o600)
      fail("UNSAFE_MODE", "Temporary warehouse must be private.", "local_io");
  } finally {
    fs.closeSync(fd);
  }
  beforeRename?.();
  validatePaths(dbPath);
  fs.renameSync(temp, dbPath);
  try {
    const dir = fs.openSync(path.dirname(dbPath), "r");
    try {
      fs.fsyncSync(dir);
    } finally {
      fs.closeSync(dir);
    }
  } catch {
    throw new WarehouseError(
      "WAREHOUSE_DURABILITY_UNCERTAIN",
      "Warehouse was replaced but directory durability could not be confirmed.",
      "uncertain",
      { warehouseApplied: true, writeOutcome: "unknown" },
    );
  }
}
export function verifyJournalPrefix(db: DB, dbPath: string) {
  const journal = readJournal(dbPath);
  const applied = Number(meta(db, "refs_applied_bytes") ?? 0),
    prefix = meta(db, "refs_prefix_hash");
  if (applied && prefix) {
    if (journal.bytes < applied)
      fail("JOURNAL_CORRUPT", "Applied journal prefix is missing.", "local_io");
    const bytes = fs.readFileSync(journalPath(dbPath)).subarray(0, applied);
    if (hash(bytes.toString("utf8")) !== prefix)
      fail("JOURNAL_CORRUPT", "Applied journal prefix changed.", "local_io");
  }
  return journal;
}
export function replayJournal(db: DB, dbPath: string) {
  const journal = verifyJournalPrefix(db, dbPath);
  const warnings: string[] = [];
  for (const e of journal.entries)
    applyReference(
      db,
      e.payload,
      journalPath(dbPath),
      e.event_id,
      undefined,
      warnings,
    );
  setMeta(db, "refs_applied_bytes", String(journal.bytes));
  setMeta(db, "refs_prefix_hash", journal.hash);
  return { ...journal, warnings };
}
export function syncWarehouse(options: BuildOptions) {
  let phase = "init";
  let db: DB | undefined,
    temp: string | undefined,
    release: (() => void) | undefined;
  let catalogTargets: ReadonlySet<string> = new Set();
  try {
    const sources = sourceOptions(options),
      dbPath = path.resolve(options.dbPath);
    validatePaths(
      dbPath,
      Object.values(sources).flatMap((p) =>
        Array.isArray(p) ? p : typeof p === "string" ? [p] : [],
      ),
    );
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    release = lock(dbPath);
    cleanupTemps(dbPath);
    temp = newTemp(dbPath);
    db = createDatabase(temp);
    catalogTargets = new Set(
      rows(db, "agents_columns").map((r) => `${r.table_name}.${r.column_name}`),
    );
    const buildId = randomUUID(),
      builtAt = new Date().toISOString(),
      warnings: string[] = [];
    let ctx: ProjectContext = {
      projects: [],
      runs: [],
      resources: [],
      references: [],
    };
    const events: UsageEvent[] = [];
    phase = "source:agentRunsDirs";
    const runScanStart = performance.now();
    const agentRuns = readAgentRuns(sources.agentRunsDirs ?? []);
    for (const r of agentRuns.agentRuns) insert(db, "dim_agent_runs", r);
    for (const d of agentRuns.decisions) insert(db, "fact_agent_decisions", d);
    const phaseTimes: Record<string, number> = {
      agentRunsScan: Math.round(performance.now() - runScanStart),
    };
    for (const key of sourceKeys) {
      phase = `source:${key}`;
      const phaseStart = performance.now();
      const file = key === "agentRunsDirs" ? null : sources[key];
      let count = 0,
        contentHash: string | null = null,
        sourceVersion: string | null = null;
      let snapshotAt = new Date().toISOString();
      const sourceWarnings: string[] = [];
      if (file) {
        if (!fs.existsSync(file))
          fail(
            "SOURCE_MISSING",
            "Configured source is missing; previous warehouse is preserved.",
          );
        if (key === "reelsDb") {
          const r = readReels(file, db);
          ctx = r;
          for (const run of ctx.runs)
            if (run.status === "blocked") {
              const key = `reels-wf:${run.id}`,
                started = run.created_at
                  ? new Date(run.created_at).toISOString()
                  : null;
              insert(
                db,
                "dim_agent_runs",
                basicRun(key, "reels_workflow", run.title ?? run.id, file, {
                  source_run_id: run.id,
                  status: "blocked",
                  project_id: run.project_id,
                  workflow_run_id: run.id,
                  workspace_path: run.workspace ? redact(run.workspace) : null,
                  started_at: started,
                  date_basis: started ? "explicit" : "unknown",
                }),
              );
              insert(
                db,
                "fact_agent_failures",
                failureRecord(
                  "reels",
                  null,
                  `reels-blocked:${run.id}`,
                  file,
                  "workflow_runs",
                  {
                    failure_kind: "workflow_blocked",
                    message: run.blocked_reason ?? "workflow blocked",
                    run_key: key,
                    project_id: run.project_id,
                    timestamp: run.updated_at,
                  },
                ),
              );
            }
          count = ctx.projects.length + ctx.runs.length;
          contentHash = r.snapshot.contentHash;
          snapshotAt = r.snapshot.snapshotAt;
          sourceVersion = String(r.snapshot.version);
        }
        if (key === "lakeDb") {
          const r = readLake(file, db);
          count = r.count;
          contentHash = r.hash;
          snapshotAt = r.snapshot.snapshotAt;
          sourceVersion = String(r.snapshot.version);
        }
        if (key === "refsDir") {
          const r = readReferences(file, db);
          count = r.count;
          contentHash = hash(rows(db, "dim_references"));
          sourceWarnings.push(...r.warnings);
        }
        if (
          key === "claudeDir" ||
          key === "codexDir" ||
          key === "creditsFile"
        ) {
          const r =
            key === "claudeDir"
              ? readClaude(file, agentRuns.known)
              : key === "codexDir"
                ? readCodex(file, agentRuns.known)
                : {
                    ...readCredits(file),
                    agentSessions: [],
                    agentFailures: [],
                  };
          persistAgentResults(db, r);
          events.push(...r.events);
          count = r.events.length;
          contentHash = hash(r.events);
          sourceWarnings.push(...r.warnings);
        }
      }
      if (key === "agyDir" && file) {
        const r = readAgy(file, agentRuns.known);
        persistAgentResults(db, r);
        count = r.agentSessions.length + r.agentFailures.length;
        contentHash = hash(r.agentFailures);
        sourceWarnings.push(...r.warnings);
      }
      if (key === "agentRunsDirs") {
        sourceWarnings.push(...agentRuns.warnings);
        count = agentRuns.agentRuns.length + agentRuns.decisions.length;
        contentHash = hash(agentRuns.agentRuns);
      }
      phaseTimes[key] = Math.round(performance.now() - phaseStart);
      warnings.push(...sourceWarnings);
      insert(db, "warehouse_sources", {
        source_id: key,
        source_kind: key,
        source_path:
          key === "agentRunsDirs"
            ? JSON.stringify(sources.agentRunsDirs ?? [])
            : (file ?? ""),
        snapshot_at: snapshotAt,
        source_version: sourceVersion,
        content_hash: contentHash,
        row_count: count,
        state:
          file || (key === "agentRunsDirs" && sources.agentRunsDirs?.length)
            ? "ready"
            : "not_configured",
        warnings_json: JSON.stringify([...new Set(sourceWarnings)]),
      });
    }
    phase = "linked_references";
    validatePaths(
      dbPath,
      ctx.references.map((r) => r.directory),
    );
    const linkedWarnings: string[] = [];
    for (const r of ctx.references) {
      const result = readReferences(r.directory, db, r.project_id);
      warnings.push(...result.warnings);
      linkedWarnings.push(...result.warnings);
    }
    if (linkedWarnings.length)
      db.prepare(
        "UPDATE warehouse_sources SET warnings_json=? WHERE source_id='reelsDb'",
      ).run(JSON.stringify([...new Set(linkedWarnings)]));
    for (const p of ctx.projects)
      document(db, {
        doc_id: `project:${p.id}`,
        entity_type: "owned_project",
        entity_id: p.id,
        project_id: p.id,
        channel: "project",
        ownership: "owned",
        title: p.title,
        body: "",
        tags: p.kind,
        source_path: sources.reelsDb!,
        updated_at: builtAt,
      });
    phase = "aggregate_usage";
    aggregateUsage(db, events, ctx);
    phase = "replay_journal";
    const journal = replayJournal(db, dbPath);
    warnings.push(...journal.warnings);
    phase = "replay_agent_journal";
    const agentJournal = replayAgentJournal(db, dbPath);
    warnings.push(...agentJournal.warnings);
    indexAgentDocuments(db);
    if (journal.pending) warnings.push("pending_journal_tail");
    for (const [key, value] of Object.entries({
      build_id: buildId,
      built_at: builtAt,
      schema_version: String(SCHEMA_VERSION),
      semantics_revision: String(CURRENT_SEMANTICS_REVISION),
      source_options: JSON.stringify(sources),
      warnings: JSON.stringify([...new Set(warnings)]),
      equiv_policy: "input-equivalent-v1",
      source_phase_ms: JSON.stringify(phaseTimes),
    }))
      setMeta(db, key, value);
    phase = "validate";
    validateDatabase(db);
    db.exec("COMMIT");
    db.close();
    db = undefined;
    phase = "publish";
    publishTemp(temp, dbPath, options.beforeRename);
    return statusWarehouse(dbPath);
  } catch (error) {
    if (error instanceof WarehouseError)
      throw new WarehouseError(error.code, error.message, error.kind, {
        ...error.details,
        phase: error.details?.phase ?? phase,
      });
    throw new WarehouseError(
      "WAREHOUSE_IO",
      "Warehouse sync failed; previous complete data is preserved. Inspect source formats and access.",
      "local_io",
      { phase, detail: safeWarehouseErrorDetail(error, catalogTargets) },
    );
  } finally {
    db?.close();
    if (temp)
      for (const p of [temp, `${temp}-journal`])
        if (fs.existsSync(p)) fs.unlinkSync(p);
    release?.();
  }
}
export function statusWarehouse(dbPath: string) {
  if (!fs.existsSync(dbPath)) return { exists: false };
  const db = readOnly(dbPath, true);
  try {
    const counts: Row = {};
    for (const r of rows(db, "agents_tables"))
      if (
        !r.table_name.startsWith("v_") &&
        r.table_name !== "unstructured_docs_fts"
      )
        counts[r.table_name] = Number(
          db.prepare(`SELECT count(*) n FROM ${r.table_name}`).get()!.n,
        );
    const bytes = Number(meta(db, "refs_applied_bytes") ?? 0),
      journal = readJournal(dbPath),
      agentJournal = readAgentJournal(dbPath);
    return {
      exists: true,
      buildId: meta(db, "build_id"),
      schemaVersion: SCHEMA_VERSION,
      builtAt: meta(db, "built_at"),
      sources: rows(db, "warehouse_sources"),
      counts,
      unmatched: Number(
        db
          .prepare(
            "SELECT count(*) n FROM dim_content_items WHERE mapping_status IN ('unmatched','ambiguous')",
          )
          .get()!.n,
      ),
      warnings: JSON.parse(meta(db, "warnings") ?? "[]"),
      sourcePhaseMs: JSON.parse(meta(db, "source_phase_ms") ?? "{}"),
      agentEventsAppliedBytes: Number(
        meta(db, "agent_events_applied_bytes") ?? 0,
      ),
      agentJournalLagBytes:
        agentJournal.bytes +
        agentJournal.pending -
        Number(meta(db, "agent_events_applied_bytes") ?? 0),
      refsAppliedBytes: bytes,
      journalLagBytes: journal.bytes + journal.pending - bytes,
      coverage: readWarehouseCoverage(db),
    };
  } finally {
    db.close();
  }
}
