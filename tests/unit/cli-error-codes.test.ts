import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fixture } from "./warehouse-fixtures";
import { errorCodes, errorKind } from "../../src/agent/tools";
import { guidance } from "../../src/agent/cli/call-guidance";
import { warehouseFailure } from "../../src/agent/cli/offline/warehouse-errors";
import { agentFailure, failureDocument, ruleOf, type CliError } from "../../src/agent/cli/outcome";
import { run } from "../../src/agent/cli/run";
import { MediaAnalysis } from "../../src/backend/analysis/media-analysis";
import { ContentLibrary } from "../../src/backend/content";
import { LocalStore } from "../../src/backend/storage/local-store";
import { WarehouseError } from "../../src/backend/warehouse/types";
import type { ErrorKind } from "../../src/shared/lib/error-kind";

// One table says what each error code of the app means and one place turns that into an exit code. What a wrong
// entry costs is a write done twice, so a code gets in only after every place that throws it was read.

const kinds: Record<ErrorKind, [exitCode: number, retry: string, writeOutcome: string, readRetry: string]> = {
  invalid: [2, "fix_input", "not_applied", "fix_input"],
  exists: [2, "fix_input", "not_applied", "fix_input"],
  not_found: [4, "fix_input", "not_applied", "fix_input"],
  unavailable: [4, "no", "not_applied", "no"],
  stale: [5, "refresh_first", "not_applied", "refresh_first"],
  busy: [6, "wait", "not_applied", "wait"],
  mismatch: [5, "inspect_first", "not_applied", "inspect_first"],
  timeout: [10, "inspect_first", "unknown", "safe"],
  local_io: [11, "inspect_first", "not_applied", "inspect_first"],
  uncertain: [7, "inspect_first", "unknown", "safe"],
};

test("a kind has one exit code, retry and write outcome", () => {
  for (const [kind, [exitCode, retry, writeOutcome, readRetry]] of Object.entries(kinds) as [ErrorKind, typeof kinds["invalid"]][]) {
    assert.deepEqual(ruleOf(kind), { exitCode, retry, writeOutcome }, kind);
    assert.deepEqual(ruleOf(kind, true), { exitCode, retry: readRetry, writeOutcome: "none" }, `${kind}, a read`);
  }
});

test("every listed code reaches the caller with the meaning of its kind", () => {
  const answer = (code: string, readOnly: boolean) => {
    const failure = agentFailure(new Error(`${code}: x`), () => ({}));
    const { exitCode, document } = failureDocument(failure, { readOnly });
    assert.equal(document.error.code, code);
    assert.equal(document.error.message, "x");
    return [exitCode, document.error.retry, document.error.writeOutcome];
  };
  for (const code of [...Object.keys(errorCodes), "STALE_ANYTHING", "ANYTHING_BUSY", "BUSY"]) {
    const [exitCode, retry, writeOutcome, readRetry] = kinds[errorKind(code)!];
    assert.deepEqual(answer(code, false), [exitCode, retry, writeOutcome], code);
    assert.deepEqual(answer(code, true), [exitCode, readRetry, "none"], `${code}, a read`);
  }
  // Names that only look like a family.
  for (const code of ["LOCK_GUARD_STALE", "BUSYBODY", "constructor"]) assert.equal(errorKind(code), undefined, code);
});

test("an id that names nothing says where the real ones are", () => {
  const missing = Object.entries(errorCodes).flatMap(([code, kind]) => (kind === "not_found" ? [code] : []));
  const input = { projectId: "content:a" };
  for (const code of missing) {
    // The tools whose declared state holds the list.
    const tool = code === "PITCH_NOT_FOUND" ? "reels_decide_pitch"
      : code === "CANDIDATE_NOT_FOUND" ? "reels_update_analysis_selection" : "reels_get_content";
    const { next, hint } = guidance(code, input, tool);
    assert.ok(next?.length || hint, code);
    for (const command of next ?? []) assert.match(command, /^reels (list|get|photos|forms|edits|status)/, code);
  }
});

/**
 * Codes the source throws that the table leaves out on purpose, by reason. A write that fails with one of them reads
 * as "unknown" and names the read that shows its state. To move a code into the table, read every place that throws it.
 */
const leftOut: Record<string, string[]> = {
  "can follow a press or another change in the Edits app": [
    "AX_ACTION_FORBIDDEN", "EDITS_CLIP_NOT_FOUND", "EDITS_CONTROL_AMBIGUOUS", "EDITS_CONTROL_NOT_FOUND",
    "EDITS_EXPORT_COPY_MISMATCH", "EDITS_EXPORT_FILE_AMBIGUOUS", "EDITS_EXPORT_NOT_STABLE", "EDITS_FPS_UNVERIFIED",
    "EDITS_HELPER_CLOSED", "EDITS_HELPER_EXIT", "EDITS_HELPER_FAILED", "EDITS_HELPER_OUTPUT_LIMIT", "EDITS_HELPER_PROTOCOL",
    "EDITS_HELPER_TIMEOUT", "EDITS_HELPER_UNAVAILABLE", "EDITS_IMPORT_AMBIGUOUS", "EDITS_IMPORT_NAME_COLLISION",
    "EDITS_IMPORT_NOT_FILE", "EDITS_IMPORT_VERIFICATION_FAILED", "EDITS_INPUT_AMBIGUOUS", "EDITS_LIBRARY_UNVERIFIED",
    "EDITS_MEDIA_INDEX_LIMIT", "EDITS_MEDIA_INDEX_UNAVAILABLE", "EDITS_PROJECT_AMBIGUOUS", "EDITS_PROJECT_FORMAT",
    "EDITS_PROJECT_ID", "EDITS_PROJECT_METADATA_UNAVAILABLE", "EDITS_PROJECT_NAME_MISMATCH", "EDITS_REQUEST_LIMIT",
    "EDITS_SLIP_GEOMETRY_UNVERIFIED", "EDITS_TIMECODE_ACTION_UNAVAILABLE", "EDITS_TREE_TRUNCATED",
    "EDITS_VERIFICATION_FAILED", "REHEARSAL_CAPTION_MISMATCH", "REHEARSAL_TARGET_CHANGED", "REHEARSAL_TARGET_USED",
    "REHEARSAL_UNAVAILABLE",
  ],
  "can follow a copied file, a rebuilt index or another write of the same call": [
    "COPY_CONFLICT", "EDIT_ALREADY_LINKED", "INSTAGRAM_SNAPSHOT", "INVALID_PROJECT_EXPORT", "LOCK_GUARD_STALE",
    "MIGRATION_RUNNING", "NATIVE_DISCONNECTED", "NATIVE_TIMEOUT", "OUTBOUND_CHANGED", "OUTBOUND_CONFLICT",
    "PHOTOS_CARD_REMOVED", "PHOTOS_CATALOG_LIMIT", "PROJECT_ALIAS_CONFLICT", "SOURCE_CHANGED", "TOO_MANY_RESOURCES",
    "UNSAFE_PATH", "UPLOAD_COVER_INVALID", "UPLOAD_JPEG_INVALID", "YOUTUBE_COLLECTION_FAILED",
  ],
  "a saved file of the app is damaged or from another version": [
    "SELECTION_FINGERPRINT", "SELECTION_FORMAT", "STORE_MISSING", "STORE_TOO_NEW",
  ],
  "kept in the state of a job, a collection or a scheduled run, not thrown to the caller": [
    "CANCELLED", "COPY_TIMEOUT", "DOWNLOAD_TIMEOUT", "ICLOUD_UPLOAD", "INSTAGRAM_API", "INSTAGRAM_AUTH",
    "INSTAGRAM_COLLECTION_FAILED", "INSTAGRAM_INSIGHTS_UNAVAILABLE", "INSTAGRAM_NETWORK", "INSTAGRAM_PERMISSION",
    "INSTAGRAM_RATE_LIMIT", "INSTAGRAM_TOKEN", "OUTBOUND_COLLISION", "OUTBOUND_EXTENSION", "OUTBOUND_NAME",
    "OUTBOUND_SOURCE", "PROVIDER_ERROR", "STATE_UNKNOWN", "aside-missing", "asset-excluded", "catalog-unreadable",
    "photos-unavailable", "sync-stopped",
  ],
  "the CLI answers it before the table": ["ABORTED", "APP_OFFLINE"],
  "no reels tool gets it: app windows, the workflow server's runs and commands of their own": [
    "CHAT_CANCELLED", "CHAT_TIMEOUT", "DEFINITION", "DSL_INPUT", "EVENT_ID_CONFLICT", "EXPERIENCE_FORM_REQUIRED", "EXTERNAL_CHANGE",
    "FOLLOWUP_MANIFEST_REQUIRED", "FORM_BOUND", "FORM_EXISTS", "GUIDE", "INVALID_BASE", "MEDIA_INVENTORY_AMBIGUOUS",
    "MEDIA_INVENTORY_REQUIRED", "MEDIA_PLAN_COVERAGE", "MEDIA_PLAN_INVENTORY", "MEDIA_PLAN_REQUIRED", "MEDIA_PREVIEW",
    "MERGE_TOO_LARGE", "MISSING_ASSETS", "MISSING_OUTPUT", "PHOTOS_ASSET_MISSING", "PHOTOS_CATALOG_STALE", "PROJECT_NOT_FOUND",
    "PROJECT_REQUIRED", "RUN_NOT_FOUND", "SESSION_WORK_REQUIRED", "SHARED_DEFINITION", "STORE_MIGRATING",
    "SUGGEST_CANCELLED", "SUGGEST_TIMEOUT", "TEXT_GUARD", "TEXT_INVALID", "USER_INPUT_REQUIRED",
  ],
};

/** Commands with their own error types and tables: warehouse-errors.ts, autopilot-errors.ts, briefing-draft-errors.ts. */
const ownTables = /^src\/(frontend|agent\/(cli|mcp|batch|evals|workflow)|backend\/(warehouse|autopilot|briefing|migration|workbench)|middleware\/(?!agent\/))/;

function thrownCodes() {
  const found = new Set<string>();
  const patterns = [
    // `CODE: text` anywhere, and a bare code or a helper's code handed to an error.
    /["'`]([A-Z][A-Z0-9]*_[A-Z0-9_]+): /g,
    /(?:Error|fail)\(\s*["'`]([A-Z][A-Z0-9_]{3,})(?::|["'`])/g,
    /Error\(\s*["'`]([a-z]+(?:-[a-z]+)+)(?::|["'`])/g,
    /\bcode: ["']([A-Z][A-Z0-9_]{3,})["']/g,
  ];
  for (const file of globSync("src/**/*.{ts,mjs}")) {
    const name = file.split(path.sep).join("/");
    if (ownTables.test(name) || name === "src/agent/tools/model/error-codes.ts") continue;
    const text = readFileSync(file, "utf8");
    for (const pattern of patterns) for (const [, code] of text.matchAll(pattern)) found.add(code);
    // A code picked by a condition: `new Error(found ? "A_B" : "A_C")`.
    for (const [, argument] of text.matchAll(/(?:Error|fail)\(([^;]{0,200})/g))
      for (const [, code] of argument.matchAll(/["'`]([A-Z][A-Z0-9]*_[A-Z0-9_]+)["'`]/g)) found.add(code);
  }
  for (const file of globSync("native/photosindex/Sources/PhotosIndexApp/*.swift"))
    for (const [, code] of readFileSync(file, "utf8").matchAll(/code: "([a-z-]+)"/g)) if (Object.hasOwn(errorCodes, code)) found.add(code);
  return found;
}

test("a new error code is put in the table or left out with a reason", () => {
  const found = thrownCodes();
  const out = Object.values(leftOut).flat();
  assert.equal(new Set(out).size, out.length, "each code is left out once");
  const unread = [...found].filter((code) => !errorKind(code) && !out.includes(code)).sort();
  assert.deepEqual(unread, [], "read where each is thrown, then add it to error-codes.ts or to leftOut above");
  assert.deepEqual(out.filter((code) => errorKind(code) || !found.has(code)), [], "left out, but listed or gone");
  assert.deepEqual(Object.keys(errorCodes).filter((code) => !found.has(code)), [], "listed, but thrown nowhere");
});

test("a card removed right after it was saved does not turn the saved write into a refusal", async () => {
  const saved = { schemaVersion: 1, updatedAt: "2026-11-02T00:00:00.000Z", projects: [{ id: "a", title: "a", date: "2026-11-02", stage: "idea", nextAction: "", publicURL: "", shared: false }] };
  const store = {
    update: async (change: (current: unknown) => unknown) => change(structuredClone(saved)),
    // Another process removed the card between the write and a read.
    load: async () => ({ ...saved, projects: [] }),
  };
  const library = new ContentLibrary(store as unknown as LocalStore);
  const { project } = await library.setPitches({ projectId: "a", pitches: [], expectedUpdatedAt: saved.updatedAt }) as { project: { id: string } };
  assert.equal(project.id, "a");
});

test("a correction that was saved is reported as saved, even when the card is gone a moment later", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-correction-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const document = { schemaVersion: 1, projectId: "a", revision: 1, runs: [], corrections: {}, results: [{ sample: { id: "s", sourcePath: "/abs/a.jpg" }, fields: { description: "old", tags: [], ocr: "" } }] };
  await mkdir(path.join(root, "media-analysis"));
  await writeFile(path.join(root, "media-analysis", createHash("sha256").update("a").digest("hex") + ".json"), JSON.stringify(document));
  let reads = 0;
  const library = { get: async () => { if (reads++) throw new Error("CONTENT_NOT_FOUND"); } };
  const analysis = new MediaAnalysis(new LocalStore(root), library as never, "unused", {} as never, []);
  const view = await analysis.correct({ projectId: "a", sampleId: "s", expectedRevision: 1, fields: { description: "new" } });
  assert.equal(view.revision, 2);
  assert.equal(view.matches[0].effective.description, "new");
});

const details = (error: unknown, readOnly = true, db?: string) =>
  (warehouseFailure(error, { command: "x", readOnly, db }) as CliError).details;

test("a warehouse error keeps its exit code and says what to do", () => {
  assert.ok(!("exitCode" in new WarehouseError("X", "x")), "the warehouse knows the kind, only the CLI the number");
  assert.partialDeepStrictEqual(details(new WarehouseError("INVALID_LIMIT", "x")), { exitCode: 2, retry: "fix_input" });
  assert.partialDeepStrictEqual(details(new WarehouseError("WAREHOUSE_BUSY", "x", "busy"), false), { exitCode: 6, retry: "wait", writeOutcome: "not_applied" });
  assert.partialDeepStrictEqual(details(new WarehouseError("QUERY_TIMEOUT", "x", "timeout")), { exitCode: 10, retry: "safe", writeOutcome: "none" });
  assert.partialDeepStrictEqual(details(new WarehouseError("QUERY_ABORTED", "x", "uncertain")), { exitCode: 7, retry: "safe", writeOutcome: "none" });
  assert.partialDeepStrictEqual(details(new WarehouseError("SCHEMA_VERSION", "x", "mismatch")), { exitCode: 5, retry: "inspect_first" });
  // Too much output is the caller's to narrow, although the number stays the one of a local failure.
  assert.partialDeepStrictEqual(details(new WarehouseError("RESULT_TOO_LARGE", "x", "local_io")), { exitCode: 11, retry: "fix_input" });
  const saved = new WarehouseError("INGEST_DURABLE_NOT_APPLIED", "x", "local_io", { durable: true });
  assert.partialDeepStrictEqual(details(saved, false), { exitCode: 11, writeOutcome: "applied" });
  const unsure = new WarehouseError("INGEST_DURABILITY_UNCERTAIN", "x", "uncertain", { durable: true, writeOutcome: "unknown" });
  assert.partialDeepStrictEqual(details(unsure, false, "/abs/my db"), {
    exitCode: 7, retry: "inspect_first", writeOutcome: "unknown", next: ["reels warehouse status --db '/abs/my db'"],
  });
});

test("reels warehouse says how to build a missing warehouse and which input to change", async () => {
  const f = fixture();
  try {
    const warehouse = async (...args: string[]) => {
      let stdout = "";
      const exit = await run(["warehouse", ...args], {
        stdin: () => Readable.from([]), stdout: (text) => (stdout += text), stderr: () => {},
        env: { ...process.env, REELS_USER_DATA: f.profile, REELS_WAREHOUSE_PATH: f.dbPath },
        cwd: () => f.root, script: path.resolve("src/agent/cli/main.ts"),
      });
      return { exit, ...JSON.parse(stdout).error };
    };
    const missing = await warehouse("schema");
    assert.partialDeepStrictEqual(missing, { exit: 2, code: "WAREHOUSE_MISSING", retry: "fix_input", writeOutcome: "none" });
    assert.match(missing.hint, /reels warehouse sync/);
    assert.equal(missing.next, undefined, "a sync writes, so it is no next command");
    await warehouse("sync");
    assert.partialDeepStrictEqual(await warehouse("query", "SELECT 1", "--limit", "abc"), { exit: 2, code: "INVALID_LIMIT", retry: "fix_input" });
    assert.partialDeepStrictEqual(await warehouse("query", "SELECT nope FROM dim_projects"), { exit: 2, code: "QUERY_FAILED", retry: "fix_input" });
  } finally {
    f.cleanup();
  }
});
