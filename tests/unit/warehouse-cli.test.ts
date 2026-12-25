import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { fixture, reference } from "./warehouse-fixtures";
import { run } from "../../src/agent/cli/run";
const script = path.resolve("src/agent/cli/main.ts");
async function cli(f: ReturnType<typeof fixture>, args: string[], input = "") {
  let out = "";
  const exit = await run(args, {
    stdin: () => Readable.from([input]),
    stdout: (t) => (out += t),
    stderr: () => {},
    env: {
      ...process.env,
      REELS_USER_DATA: f.profile,
      REELS_WAREHOUSE_PATH: f.dbPath,
    },
    cwd: () => f.root,
    script,
  });
  return { exit, out, data: () => JSON.parse(out) };
}
test("offline CLI status/schema/sync/query/search/ingest and plain error envelopes", async () => {
  const f = fixture();
  try {
    assert.equal(
      (await cli(f, ["warehouse", "status"])).data().data.exists,
      false,
    );
    assert.equal(fs.existsSync(f.dbPath), false);
    assert.equal((await cli(f, ["warehouse", "schema"])).exit, 2);
    assert.equal((await cli(f, ["warehouse", "sync"])).exit, 0);
    const ingested = await cli(
      f,
      ["warehouse", "ingest-ref", "--stdin"],
      JSON.stringify(reference()),
    );
    assert.equal(ingested.exit, 0);
    assert.equal(ingested.data().data.durable, true);
    assert.equal(
      (
        await cli(f, [
          "warehouse",
          "query",
          "SELECT count(*) n FROM dim_references",
        ])
      ).data().data.rows[0].n,
      1,
    );
    assert.equal(
      (await cli(f, ["warehouse", "search", "초밥"])).data().data.rowCount,
      1,
    );
    assert.match(
      (
        await cli(f, [
          "warehouse",
          "schema",
          "--table",
          "dim_references",
          "--plain",
        ])
      ).out,
      /source_url/,
    );
    const invalid = await cli(f, [
      "warehouse",
      "query",
      "DROP TABLE dim_references",
      "--plain",
    ]);
    assert.equal(invalid.exit, 2);
    assert.equal(invalid.data().error.writeOutcome, "none");
    assert.equal(
      (
        await cli(
          f,
          ["warehouse", "ingest-ref", "--stdin", "--file", "demo.json"],
          "{}",
        )
      ).exit,
      2,
    );
    assert.equal(
      (await cli(f, ["warehouse", "query", "SELECT 1", "--limit", "1001"]))
        .exit,
      2,
    );
    assert.equal(
      (await cli(f, ["warehouse", "status", "--file", "demo.json"])).exit,
      2,
    );
    assert.match((await cli(f, ["completion", "zsh"])).out, /warehouse/);
    assert.match((await cli(f, ["warehouse", "--help"])).out, /ingest-ref/);
  } finally {
    f.cleanup();
  }
});

test("CLI accepts options before SQL, compact schema, and JSONL seed directory", async () => {
  const f = fixture();
  try {
    const refs = path.join(f.sources, "seed");
    fs.mkdirSync(refs);
    const seed = reference({
      reference: {
        ...reference().reference,
        source_file: "/private/data/seed-source.json",
      },
    });
    fs.writeFileSync(
      path.join(refs, "reels-references.jsonl"),
      JSON.stringify(seed) + "\n",
    );
    const synced = await cli(f, ["warehouse", "sync", "--refs-dir", refs]);
    assert.equal(synced.exit, 0, synced.out);
    assert.equal(synced.data().data.counts.dim_references, 1);
    const queried = await cli(f, [
      "warehouse",
      "query",
      "--limit",
      "5",
      "SELECT source_file FROM dim_references -- note",
      "--plain",
    ]);
    assert.equal(queried.exit, 0, queried.out);
    assert.equal(
      JSON.parse(queried.out).rows[0].source_file,
      "/private/data/seed-source.json",
    );
    assert.equal(
      (await cli(f, ["warehouse", "search", "--limit", "5", "초밥"])).data()
        .data.rowCount,
      1,
    );
    const schema = await cli(f, ["warehouse", "schema", "--plain"]);
    assert.equal(schema.exit, 0);
    assert.match(schema.out, /\| Table \/ view \| Grain/);
    assert.match(schema.out, /Recommended queries/);
    assert.ok(
      Buffer.byteLength(schema.out) < 14000,
      `schema size ${Buffer.byteLength(schema.out)}`,
    );
    const error = await cli(f, [
      "warehouse",
      "query",
      "--limit=5",
      "SELECT nonexistent FROM dim_references",
      "--plain",
    ]);
    assert.equal(error.exit, 2);
    assert.equal(error.data().error.detail, "no such column: nonexistent");
  } finally {
    f.cleanup();
  }
});
