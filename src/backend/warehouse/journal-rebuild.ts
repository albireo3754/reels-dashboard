import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { replayAgentJournal } from "./agent-journal";
import { indexAgentDocuments } from "./agent-records";
import {
  createDatabase,
  newTemp,
  publishTemp,
  replayJournal,
  validateDatabase,
} from "./build";
import { SCHEMA_VERSION } from "./schema";
import { meta, readOnly, setMeta, sqlite } from "./sqlite";
import type { DB } from "./types";

/**
 * Applies both journals to a private copy of the current warehouse, validates it
 * and publishes it in place of `dbPath`. The caller holds the lock; an error from
 * `publishTemp` can carry `details.warehouseApplied` once the rename has happened,
 * so the caller maps it to its durable-write outcome.
 */
export async function rebuildWarehouseFromJournals(
  dbPath: string,
  beforeRename?: () => void,
) {
  const temp = newTemp(dbPath);
  let db: DB | undefined;
  try {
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
    const references = replayJournal(db, dbPath);
    const agentEvents = replayAgentJournal(db, dbPath);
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
          ...references.warnings,
          ...agentEvents.warnings,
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
    return { references, agentEvents };
  } finally {
    db?.close();
    for (const p of [temp, `${temp}-journal`])
      if (fs.existsSync(p)) fs.unlinkSync(p);
  }
}
