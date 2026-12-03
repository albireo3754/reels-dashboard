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
