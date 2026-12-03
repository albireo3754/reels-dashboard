import test from "node:test";
import assert from "node:assert/strict";
import { syncWarehouse } from "../../src/shared/lib/warehouse/build";
import { readOnly, rows } from "../../src/shared/lib/warehouse/sqlite";
import { fixture, blogRestorationFixture } from "./warehouse-fixtures";

const photoBlocks = [
  { className: "se-component se-image", images: [{}] },
  { className: "se-imageGroup se-component", images: [{}] },
  { className: "se-placesMap", images: [{}, {}, {}] },
  { className: "se-sticker", images: [{}] },
  { className: "se-oglink", images: [{}] },
  { className: "se-imageExtra", images: [{}] },
];
for (const [label, blocks, seedPhotos, expected] of [
  ["photo components only", photoBlocks, undefined, 2],
  ["mixed seed and linked restoration", photoBlocks, 2, 2],
  ["legacy classless restoration", [{ images: [{}] }], 5, 5],
  ["known non-photo components", [{ className: "se-placesMap", images: [{}] }], 5, 0],
  ["image strip", [{ className: "se-imageStrip", images: [{}, {}] }], undefined, 2],
] as const) {
  test(`H-01 ${label}`, () => {
    const f = fixture();
    try {
      const refsDir = blogRestorationFixture(f, [...blocks], seedPhotos);
      syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, refsDir });
      const db = readOnly(f.dbPath, true);
      try {
        const [r] = rows(db, "dim_references");
        assert.equal(r.photo_count, expected);
        assert.equal(r.title, seedPhotos === undefined ? "Folder name" : "Seed title");
      } finally { db.close(); }
    } finally { f.cleanup(); }
  });
}

import fs from "node:fs";
import path from "node:path";
import { WarehouseError } from "../../src/shared/lib/warehouse/types";
import { safeWarehouseErrorDetail, queryErrorDetail } from "../../src/shared/lib/warehouse/diagnostics";

test("H-02 safe diagnostics reject source bodies, paths and unknown constraint targets", () => {
  const targets = new Set(["dim_references.title"]);
  assert.equal(safeWarehouseErrorDetail(new Error("NOT NULL constraint failed: dim_references.title"), targets), "NOT NULL constraint failed: dim_references.title");
  for (const message of ["NOT NULL constraint failed: private_secret.body", "CHECK constraint failed: secret", "NOT NULL constraint failed: dim_references.title 'secret'"])
    assert.equal(safeWarehouseErrorDetail(new Error(message), targets), "Error");
  assert.equal(safeWarehouseErrorDetail({ name: "ZodError", message: "secret-body" }), "ZodError");
  assert.equal(safeWarehouseErrorDetail({ name: "/private/secret 'body'" }), "Error");
  assert.equal(queryErrorDetail(new Error("no such column: missing_column")), "no such column: missing_column");
});

test("H-02 sync failures carry phase and safe detail while preserving the existing DB", () => {
  const f = fixture();
  try {
    const options = { dbPath: f.dbPath, profileRoot: f.profile };
    syncWarehouse(options);
    const before = fs.readFileSync(f.dbPath);
    for (const [error, detail] of [
      [new Error("NOT NULL constraint failed: dim_references.title"), "NOT NULL constraint failed: dim_references.title"],
      [Object.assign(new Error("ENOENT /private/secret-path"), { code: "ENOENT" }), "fs:ENOENT"],
      [new SyntaxError('Unexpected token secret-body in JSON'), "SyntaxError"],
    ] as const) {
      assert.throws(() => syncWarehouse({ ...options, beforeRename: () => { throw error; } }), (e: unknown) => {
        assert.ok(e instanceof WarehouseError);
        assert.equal(e.code, "WAREHOUSE_IO");
        assert.deepEqual(e.details, { phase: "publish", detail });
        assert.doesNotMatch(JSON.stringify(e), /secret-path|secret-body/);
        return true;
      });
      assert.deepEqual(fs.readFileSync(f.dbPath), before);
    }
    const refsDir = path.join(f.sources, "refs");
    fs.mkdirSync(refsDir);
    fs.writeFileSync(path.join(refsDir, "bad.json"), '{"secret-body": invalid}');
    assert.throws(() => syncWarehouse({ ...options, refsDir }), (e: any) => {
      assert.equal(e.code, "SOURCE_PARSE");
      assert.equal(e.details.phase, "source:refsDir");
      assert.doesNotMatch(JSON.stringify(e), /secret-body/);
      return true;
    });
    assert.throws(() => syncWarehouse({ ...options, lakeDb: path.join(f.sources, "missing") }), (e: any) =>
      e.code === "SOURCE_MISSING" && e.details.phase === "source:lakeDb");
    // Configuration parsing occurs before any source opens, but still gets init diagnostics.
    fs.mkdirSync(f.dbPath + ".sources", { recursive: true });
    fs.writeFileSync(path.join(f.dbPath + ".sources", "config.json"), '{"secret-body": invalid}');
    assert.throws(() => syncWarehouse(options), (e: any) => {
      assert.deepEqual(e.details, { phase: "init", detail: "SyntaxError" });
      assert.doesNotMatch(JSON.stringify(e), /secret-body/);
      return true;
    });
    assert.deepEqual(fs.readFileSync(f.dbPath), before);
  } finally { f.cleanup(); }
});

import { sqlite, insert, setMeta } from "../../src/shared/lib/warehouse/sqlite";
import { statusWarehouse } from "../../src/shared/lib/warehouse/build";
import { readWarehouseCoverage, CURRENT_SEMANTICS_REVISION } from "../../src/shared/lib/warehouse/coverage";
import { lakeFixture, reference } from "./warehouse-fixtures";
import { applyReference, parseReference } from "../../src/shared/lib/warehouse/readers/references";
import { catalog } from "../../src/shared/lib/warehouse/catalog";

test("H-03 status coverage measures tokens, metric gaps, partial usage and semantic revision", () => {
  const f = fixture();
  try {
    const initial = syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    assert.deepEqual(initial.coverage?.limits, []);
    const db = new (sqlite().DatabaseSync)(f.dbPath);
    try {
      for (const [id, provider, project, total, status, turns] of [
        ["a", "claude", null, 100, "complete", null],
        ["b", "claude", "demo-project", 100, "complete", 1],
        ["c", "codex", null, null, "partial", null],
        ["d", "api", null, 1, "complete", 1],
        ["e", "api", "demo-project", 2, "complete", 1],
      ] as const) insert(db, "fact_ai_sessions", {
        session_id: id, source_session_id: id, provider, project_id: project,
        source_type: provider === "claude" ? "claude_session" : provider === "codex" ? "codex_session" : "credit_reservation",
        usage_date_kst: "2026-01-02", source_file: "synthetic.jsonl", usage_status: status,
        cost_status: "unknown", attribution_method: project ? "explicit_id" : "unattributed",
        total_tokens: total, uncached_input_tokens: total, cache_creation_tokens: 0,
        cache_read_tokens: 0, output_tokens: 0, turn_count: turns,
      });
      insert(db, "dim_content_items", { content_key: "blog", platform: "naver_blog", native_id: "demo", channel: "blog", mapping_status: "unmatched" });
      const coverage = readWarehouseCoverage(db);
      assert.equal(coverage.scope, "configured_sources_only");
      assert.deepEqual(coverage.tokens.find((t) => t.provider === "claude"), {
        provider: "claude", segments: 2, total_tokens: 200, unattributed_tokens: 100,
        unattributed_pct: 50, null_turn_segments: 1, non_complete_segments: 0,
      });
      assert.equal(coverage.tokens.find((t) => t.provider === "api")?.unattributed_pct, 33.3);
      assert.equal(coverage.tokens.find((t) => t.provider === "codex")?.unattributed_pct, null);
      assert.deepEqual(coverage.metrics, [{ platform: "naver_blog", items: 1, metric_rows: 0 }]);
      assert.deepEqual(coverage.limits, ["tokens_mostly_unattributed:claude", "no_metrics:naver_blog", "benchmark_no_comparable", "partial_usage_present"]);
      for (const revision of [null, "1", String(CURRENT_SEMANTICS_REVISION)]) {
        if (revision === null) db.exec("DELETE FROM warehouse_meta WHERE key='semantics_revision'");
        else setMeta(db, "semantics_revision", revision);
        assert.equal(readWarehouseCoverage(db).limits.includes("rebuild_recommended"), revision !== String(CURRENT_SEMANTICS_REVISION));
      }
      const q = catalog(db).queries.find((q) => q.query_id === "usage-coverage")!;
      assert.ok(db.prepare(q.example_sql).all().every((r) => "unattributed_pct" in r && "total_tokens" in r));
    } finally { db.close(); }
    const status = statusWarehouse(f.dbPath);
    assert.equal(status.coverage?.tokens.length, 3);
    assert.deepEqual(status.warnings, initial.warnings);
    assert.equal(status.unmatched, 1);
  } finally { f.cleanup(); }
});

test("H-03 benchmark coverage distinguishes absent, small, comparable and unknown-age cohorts", () => {
  const f = fixture();
  try {
    const lakeDb = path.join(f.sources, "lake.sqlite");
    lakeFixture(lakeDb);
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, lakeDb });
    const db = new (sqlite().DatabaseSync)(f.dbPath);
    try {
      assert.deepEqual(readWarehouseCoverage(db).metrics, [{ platform: "instagram", items: 1, metric_rows: 2 }]);
      assert.equal(readWarehouseCoverage(db).benchmark.no_comparable_reference, 1);
      for (let i = 0; i < 3; i++) {
        const input = reference({ event_id: `benchmark-${i}` });
        input.reference.source_url = `https://www.instagram.com/reel/COVERAGE${i}/`;
        applyReference(db, parseReference(input), "synthetic.json");
        assert.equal(readWarehouseCoverage(db).benchmark[i < 2 ? "small_sample" : "comparable"], 1);
      }
      assert.ok(!readWarehouseCoverage(db).limits.includes("benchmark_no_comparable"));
      db.exec("UPDATE fact_content_metrics SET age_hours=NULL");
      assert.equal(readWarehouseCoverage(db).benchmark.age_unknown_or_outside_window, 1);
      assert.ok(readWarehouseCoverage(db).limits.includes("benchmark_no_comparable"));
    } finally { db.close(); }
  } finally { f.cleanup(); }
});
