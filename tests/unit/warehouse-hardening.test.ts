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
  assert.equal(safeWarehouseErrorDetail({ name: "sk_live_ABCDEF123456" }), "Error");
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
      for (const revision of [null, "1", "not-a-number", String(CURRENT_SEMANTICS_REVISION)]) {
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

import { searchWarehouse, type SearchOptions } from "../../src/shared/lib/warehouse/search";
import { ingestReference } from "../../src/shared/lib/warehouse/ingest";
import { run } from "../../src/app/cli/run";
import { Readable } from "node:stream";

async function hardeningCli(f: ReturnType<typeof fixture>, args: string[]) {
  let out = "";
  const exit = await run(["warehouse", ...args], {
    stdin: () => Readable.from([]), stdout: (t) => { out += t; }, stderr: () => {},
    env: { ...process.env, REELS_USER_DATA: f.profile, REELS_WAREHOUSE_PATH: f.dbPath },
    cwd: () => f.root, script: path.resolve("src/app/cli/main.ts"),
  });
  return { exit, out };
}

test("H-04 lightweight hits retain identity/rank, include combinations and scoped empty counts", async () => {
  const f = fixture();
  try {
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    for (let i = 0; i < 3; i++) {
      const input = reference({ event_id: `light-${i}` });
      Object.assign(input.reference, {
        project_id: "demo-project", source_url: `https://www.instagram.com/reel/LIGHT${i}/`,
        raw_metrics_json: { note: "synthetic detail ".repeat(2000) },
      });
      await ingestReference(f.dbPath, input);
    }
    const db = readOnly(f.dbPath, true);
    try {
      const base = searchWarehouse(db, "초밥");
      assert.equal(base.results.length, 3);
      assert.deepEqual(Object.keys(base.results[0]).sort(), ["doc_id", "entity_type", "entity_id", "project_id", "channel", "ownership", "title", "snippet", "rank", "source_path", "entity_table", "entity_key"].sort());
      assert.equal(base.results[0].entity_table, "dim_references");
      assert.equal(base.results[0].entity_key, "ref_id");
      assert.ok(!("projects" in base));
      assert.ok(!("scopeDocCount" in base));
      const flags = ["metadata", "metrics", "cost"] as const;
      for (let mask = 0; mask < 8; mask++) {
        const include = flags.filter((_, i) => mask & (1 << i));
        const result = searchWarehouse(db, "초밥", { include });
        assert.deepEqual(result.results.map((r) => [r.doc_id, r.rank]), base.results.map((r) => [r.doc_id, r.rank]));
        assert.equal("metadata" in result.results[0], include.includes("metadata"));
        assert.equal("metrics" in result.results[0], include.includes("metrics"));
        assert.equal("projects" in result, include.includes("cost"));
        if (result.projects) assert.deepEqual(Object.keys(result.projects), ["demo-project"]);
      }
      const full = searchWarehouse(db, "초밥", { include: flags });
      assert.ok(Buffer.byteLength(JSON.stringify(base)) < Buffer.byteLength(JSON.stringify(full)) / 5);
      for (const text of ["없는문서", "무"]) {
        assert.equal(searchWarehouse(db, text).scopeDocCount, 4);
        assert.equal(searchWarehouse(db, text, { ownership: "reference", entityType: "reference_reel", channel: "reels" }).scopeDocCount, 3);
        assert.equal(searchWarehouse(db, text, { channel: "blog", ownership: "owned" }).scopeDocCount, 0);
        assert.equal(searchWarehouse(db, text, { entityType: "owned_project" }).scopeDocCount, 1);
        assert.equal(searchWarehouse(db, text, { channel: "naver-clip" }).scopeDocCount, 0);
      }
      assert.throws(() => searchWarehouse(db, "초밥", { include: ["bogus"] as unknown as SearchOptions["include"] }), (e: any) => e.code === "INVALID_INPUT" && e.exitCode === 2);
    } finally { db.close(); }
    const invalid = await hardeningCli(f, ["search", "초밥", "--include", "bogus"]);
    assert.equal(invalid.exit, 2);
    assert.equal(JSON.parse(invalid.out).error.code, "INVALID_INPUT");
    const included = await hardeningCli(f, ["search", "초밥", "--include", "metadata,metrics,cost"]);
    assert.equal(included.exit, 0);
    const result = JSON.parse(included.out).data;
    assert.equal(result.results[0].metrics.length, 1);
    assert.equal(result.results[0].metadata.title, "여행지에서 먹는 초밥");
    assert.deepEqual(Object.keys(result.projects), ["demo-project"]);
  } finally { f.cleanup(); }
});

import { COLUMN_SEMANTICS_OVERRIDES } from "../../src/shared/lib/warehouse/catalog-semantics";
import { plainCatalog } from "../../src/shared/lib/warehouse/catalog";

test("H-05 all semantics overrides target real catalog columns and table plain output is complete", async () => {
  const f = fixture();
  try {
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const db = readOnly(f.dbPath, true);
    let columnNames: string[];
    try {
      const all = catalog(db);
      const columns = new Map(all.columns.map((c) => [`${c.table_name}.${c.column_name}`, c]));
      assert.equal(Object.keys(COLUMN_SEMANTICS_OVERRIDES).length, 15);
      for (const [key, meaning] of Object.entries(COLUMN_SEMANTICS_OVERRIDES)) {
        assert.ok(columns.has(key), `Orphan semantics key: ${key}`);
        assert.equal(columns.get(key)!.semantics, meaning);
      }
      columnNames = catalog(db, "dim_references").columns.map((c) => c.column_name);
      const plain = plainCatalog(catalog(db, "dim_references"));
      for (const name of columnNames) assert.ok(plain.includes(`| ${name} |`), name);
      assert.match(plain, /Unicode code points/);
      assert.match(plain, /se-imageStrip/);
      assert.ok(Buffer.byteLength(plainCatalog(all)) < 10000);
    } finally { db.close(); }
    const result = await hardeningCli(f, ["schema", "--table", "dim_references", "--plain"]);
    assert.equal(result.exit, 0);
    assert.match(result.out, /열 \| 타입 \| 단위 \| NULL \| 의미/);
    for (const name of columnNames) assert.ok(result.out.includes(`| ${name} |`), name);
    const compact = await hardeningCli(f, ["schema", "--plain"]);
    assert.equal(compact.exit, 0);
    assert.ok(Buffer.byteLength(compact.out) < 10000);
  } finally { f.cleanup(); }
});
