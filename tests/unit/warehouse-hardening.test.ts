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
