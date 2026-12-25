import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fixture, reference } from "./warehouse-fixtures";
import {
  ingestReference,
  readOnly,
  executeQuery,
  searchWarehouse,
} from "../../src/backend/warehouse";
import { runWorker } from "../../src/agent/cli/offline/warehouse-query-worker";
const script = path.resolve("src/agent/cli/main.ts");
test("hybrid NFC search, literal FTS terms, filters and metrics have one document per result", async () => {
  const f = fixture();
  try {
    await ingestReference(f.dbPath, reference());
    const db = readOnly(f.dbPath, true);
    try {
      for (const q of [
        "여행지",
        "초밥",
        "english",
        "식감으로".normalize("NFD"),
      ])
        assert.equal(searchWarehouse(db, q).rowCount, 1);
      assert.equal(searchWarehouse(db, "초밥").mode, "bounded_substring_scan");
      assert.equal(
        searchWarehouse(db, "여행지 초밥", {
          ownership: "reference",
          channel: "reels",
          limit: 1,
        }).rowCount,
        1,
      );
      assert.equal(
        searchWarehouse(db, "여행지", { ownership: "owned" }).rowCount,
        0,
      );
      assert.equal(searchWarehouse(db, '" OR *').rowCount, 0);
      assert.equal(searchWarehouse(db, "초밥", { include: ["metrics"] }).results[0].metrics!.length, 1);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("query lexer allows SELECT/CTE/window, preserves literals, rejects objects and writes", async () => {
  const f = fixture();
  try {
    await ingestReference(f.dbPath, reference());
    const db = readOnly(f.dbPath, true);
    try {
      for (const sql of [
        "SELECT ';DROP' text; -- trailing",
        "WITH a AS (SELECT ref_id FROM dim_references) SELECT * FROM a",
        "SELECT row_number() OVER (ORDER BY ref_id) n FROM main.dim_references",
        "SELECT count(*) FROM dim_references r JOIN fact_reference_metrics m USING(ref_id)",
        "SELECT 1 AS one -- note",
        "SELECT * FROM (SELECT 1 AS one -- note\n)",
        "SELECT * FROM ((dim_references))",
        "SELECT count(*) FROM (dim_references r JOIN fact_reference_metrics m USING(ref_id))",
      ])
        assert.equal(executeQuery(db, sql).rowCount, 1);
      assert.equal(
        executeQuery(db, "SELECT 9223372036854775807 n").rows[0].n,
        "9223372036854775807",
      );
      for (const sql of [
        "DROP TABLE dim_references",
        "SELECT 1; SELECT 2",
        "PRAGMA user_version",
        "SELECT * FROM 'sqlite_master'",
        "SELECT * FROM \"PrAgMa_table_info\"('dim_references')",
        "SELECT * FROM unstructured_docs_fts_data",
        "SELECT load_extension('x')",
        "WITH a AS (DELETE FROM dim_references RETURNING *) SELECT * FROM a",
        "SELECT * FROM temp.dim_references",
        "SELECT * FROM sqlite_master",
        "ATTACH DATABASE 'x' AS x",
        "SELECT * FROM (dbstat)",
        "SELECT * FROM ((dbstat))",
        "SELECT * FROM (json_each('[1,2]'))",
        "SELECT * FROM (dim_references, json_each('[1,2]'))",
        "SELECT * FROM (dim_references JOIN json_each('[1,2]'))",
        "WITH json_each AS (SELECT 1) SELECT * FROM (json_each('[1,2]'))",
      ])
        assert.throws(() => executeQuery(db, sql), sql);
      assert.equal(
        executeQuery(
          db,
          "WITH RECURSIVE a(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM a WHERE x<20) SELECT * FROM a",
          3,
        ).truncated,
        true,
      );
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("worker enforces wall timeout, output cap, then remains usable", async () => {
  const f = fixture();
  try {
    await ingestReference(f.dbPath, reference());
    const started = Date.now();
    await assert.rejects(
      runWorker(script, {
        dbPath: f.dbPath,
        kind: "query",
        sql: "WITH RECURSIVE a(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM a) SELECT sum(x) FROM a",
        limit: 1,
      }),
      (e) => (e as any).code === "QUERY_TIMEOUT",
    );
    assert.ok(Date.now() - started < 7000);
    await assert.rejects(
      runWorker(script, {
        dbPath: f.dbPath,
        kind: "query",
        sql: "SELECT hex(zeroblob(2000000)) big",
        limit: 1,
      }),
      (e) => (e as any).code === "RESULT_TOO_LARGE",
    );
    const result = await runWorker(script, {
      dbPath: f.dbPath,
      kind: "query",
      sql: "SELECT count(*) n FROM dim_references",
      limit: 1,
    });
    assert.equal(result.rows[0].n, 1);
  } finally {
    f.cleanup();
  }
});

test("query worker returns bounded SQL diagnostics without filesystem paths", async () => {
  const f = fixture();
  try {
    await ingestReference(f.dbPath, reference());
    for (const [sql, detail] of [
      [
        "SELECT missing_demo_column FROM dim_references",
        "no such column: missing_demo_column",
      ],
      ["SELECT 1 +", 'near ")": syntax error'],
    ]) {
      await assert.rejects(
        runWorker(script, { dbPath: f.dbPath, kind: "query", sql, limit: 1 }),
        (e: any) =>
          e.code === "QUERY_FAILED" &&
          e.details.detail === detail &&
          e.details.detail.length <= 200,
      );
    }
    const { queryErrorDetail } = await import(
      "../../src/backend/warehouse/diagnostics"
    );
    for (const message of [
      "unable to open database file: /private/data/secret.sqlite",
      'near "/private/data/secret": syntax error',
      "no such column: /private/data/secret",
    ]) {
      const detail = queryErrorDetail(new Error(message));
      assert.ok(!detail.includes("/private") && detail.length <= 200);
    }
    assert.equal(
      queryErrorDetail(new Error("no such column: " + "a".repeat(500))).length,
      200,
    );
  } finally {
    f.cleanup();
  }
});

test("search calculates project cost once for multiple hits from the same project", async () => {
  const { syncWarehouse } = await import(
    "../../src/backend/warehouse/build"
  );
  const f = fixture();
  try {
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    for (let i = 0; i < 3; i++) {
      const input = reference({ event_id: `search-${i}` });
      Object.assign(input.reference, {
        project_id: "demo-project",
        source_url: `https://www.instagram.com/reel/SEARCH${i}/`,
      });
      await ingestReference(f.dbPath, input);
    }
    const db = readOnly(f.dbPath, true);
    try {
      let lookups = 0;
      const proxy = new Proxy(db, {
        get(target, prop) {
          if (prop !== "prepare") return Reflect.get(target, prop);
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (!sql.includes("v_agents_project_cost_roi")) return stmt;
            return new Proxy(stmt, {
              get(statement, key) {
                if (key === "get")
                  return (...args: any[]) => {
                    lookups++;
                    return statement.get(...args);
                  };
                return Reflect.get(statement, key);
              },
            });
          };
        },
      });
      const result = searchWarehouse(proxy, "초밥", { include: ["cost"] });
      assert.equal(result.rowCount, 3);
      assert.equal(lookups, 1);
      assert.deepEqual(Object.keys(result.projects!), ["demo-project"]);
      assert.equal(result.projects!["demo-project"].project_id, "demo-project");
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
