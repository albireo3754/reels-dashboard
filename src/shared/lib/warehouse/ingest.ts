import { verifyAgentJournalPrefix, replayAgentJournal } from "./agent-journal";
import { indexAgentDocuments } from "./agent-records";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { parseReference, validateDocumentSize } from "./readers/references";
import { referenceIdentity } from "./identity";
import { validatePaths } from "./paths";
import { lock } from "./lock";
import { appendReference } from "./reference-journal";
import { sqlite, readOnly, setMeta, meta, version } from "./sqlite";
import {
  newTemp,
  cleanupTemps,
  createDatabase,
  replayJournal,
  verifyJournalPrefix,
  validateDatabase,
  publishTemp,
  statusWarehouse,
} from "./build";
import { SCHEMA_VERSION } from "./schema";
import { WarehouseError, fail, type DB } from "./types";
export async function ingestReference(
  dbPath: string,
  input: unknown,
  beforeRename?: () => void,
) {
  const payload = parseReference(input),
    id = referenceIdentity(
      payload.reference.source_url,
      payload.reference.platform,
    );
  validatePaths(dbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const release = lock(dbPath);
  let temp: string | undefined, db: DB | undefined;
  try {
    cleanupTemps(dbPath);
    if (fs.existsSync(dbPath)) {
      const source = readOnly(dbPath);
      try {
        if (version(source) !== SCHEMA_VERSION)
          fail(
            "SCHEMA_VERSION",
            version(source) > SCHEMA_VERSION
              ? "Warehouse is newer than this CLI; update the CLI."
              : "Warehouse schema is older; run reels warehouse sync before ingest-ref.",
            5,
          );
        verifyJournalPrefix(source, dbPath);
        verifyAgentJournalPrefix(source, dbPath);
        const prior = source
          .prepare("SELECT * FROM dim_references WHERE ref_id=?")
          .get(id.refId);
        validateDocumentSize({ ...prior, ...payload.reference });
        const sources = JSON.parse(meta(source, "source_options") ?? "{}");
        validatePaths(
          dbPath,
          Object.values(sources).flatMap((v) =>
            Array.isArray(v) ? v : typeof v === "string" ? [v] : [],
          ),
        );
        if (
          payload.reference.project_id &&
          !source
            .prepare("SELECT 1 FROM dim_projects WHERE project_id=?")
            .get(payload.reference.project_id)
        )
          fail("PROJECT_MISSING", "Reference project is unknown.");
      } finally {
        source.close();
      }
    } else if (payload.reference.project_id)
      fail(
        "PROJECT_MISSING",
        "Sync the project before ingesting its reference.",
      );
    const appended = appendReference(dbPath, payload, id.refId);
    let applied = false;
    try {
      temp = newTemp(dbPath);
      if (fs.existsSync(dbPath)) {
        const source = readOnly(dbPath, true);
        try {
          await sqlite().backup(source, temp);
        } finally {
          source.close();
        }
        db = new (sqlite().DatabaseSync)(temp, { allowExtension: false });
        db.exec(
          "PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE",
        );
      } else db = createDatabase(temp);
      const replay = replayJournal(db, dbPath);
      const agentReplay = replayAgentJournal(db, dbPath);
      indexAgentDocuments(db);
      setMeta(
        db,
        "warnings",
        JSON.stringify([
          ...new Set([
            ...JSON.parse(meta(db, "warnings") ?? "[]").filter(
              (warning: string) =>
                warning !== "decision_supersede_target_missing",
            ),
            ...replay.warnings,
            ...agentReplay.warnings,
          ]),
        ]),
      );
      setMeta(db, "build_id", randomUUID());
      setMeta(db, "built_at", new Date().toISOString());
      setMeta(db, "schema_version", String(SCHEMA_VERSION));
      validateDatabase(db);
      db.exec("COMMIT");
      db.close();
      db = undefined;
      publishTemp(temp, dbPath, beforeRename);
      applied = true;
      return {
        durable: true,
        warehouseApplied: true,
        refId: id.refId,
        eventId: appended.event.event_id,
        duplicate: appended.duplicate,
        warehouse: statusWarehouse(dbPath),
      };
    } catch (error) {
      if (
        applied ||
        (error instanceof WarehouseError && error.details?.warehouseApplied)
      )
        throw new WarehouseError(
          "INGEST_DURABILITY_UNCERTAIN",
          "Reference is durable and warehouse was replaced; inspect status before retrying.",
          7,
          {
            durable: true,
            warehouseApplied: true,
            refId: id.refId,
            eventId: appended.event.event_id,
            writeOutcome: "unknown",
          },
        );
      throw new WarehouseError(
        "INGEST_DURABLE_NOT_APPLIED",
        "Reference is durable; run sync or retry this event to apply it.",
        11,
        {
          durable: true,
          warehouseApplied: false,
          refId: id.refId,
          eventId: appended.event.event_id,
        },
      );
    }
  } finally {
    db?.close();
    if (temp)
      for (const p of [temp, `${temp}-journal`])
        if (fs.existsSync(p)) fs.unlinkSync(p);
    release();
  }
}
