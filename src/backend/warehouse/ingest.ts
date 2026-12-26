import { verifyAgentJournalPrefix } from "./agent-journal";
import fs from "node:fs";
import path from "node:path";
import { parseReference, validateDocumentSize } from "./readers/references";
import { referenceIdentity } from "./identity";
import { validatePaths } from "./paths";
import { lock } from "./lock";
import { appendReference } from "./reference-journal";
import { readOnly, meta, version } from "./sqlite";
import {
  cleanupTemps,
  verifyJournalPrefix,
  statusWarehouse,
} from "./build";
import { rebuildWarehouseFromJournals } from "./journal-rebuild";
import { SCHEMA_VERSION } from "./schema";
import { WarehouseError, fail } from "./types";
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
            "mismatch",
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
      await rebuildWarehouseFromJournals(dbPath, beforeRename);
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
          "uncertain",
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
        "local_io",
        {
          durable: true,
          warehouseApplied: false,
          refId: id.refId,
          eventId: appended.event.event_id,
        },
      );
    }
  } finally {
    release();
  }
}
