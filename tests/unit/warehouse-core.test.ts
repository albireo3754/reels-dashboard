import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture, lakeFixture, reference } from "./warehouse-fixtures";
import {
  syncWarehouse,
  statusWarehouse,
  readOnly,
  rows,
  catalog,
  referenceIdentity,
  resolveDbPath,
  searchWarehouse,
} from "../../src/backend/warehouse";
import { validatePaths } from "../../src/backend/warehouse/paths";
import { lock } from "../../src/backend/warehouse/lock";
test("sync actual source columns, source invariance, catalog, atomic replacement and latest error", () => {
  const f = fixture();
  try {
    const lake = path.join(f.sources, "lake.sqlite");
    lakeFixture(lake);
    const refs = path.join(f.sources, "refs");
    fs.mkdirSync(refs);
    fs.writeFileSync(path.join(refs, "demo.json"), JSON.stringify(reference()));
    const before = fs.readFileSync(f.reels),
      stat = fs.statSync(f.reels);
    const options = {
      dbPath: f.dbPath,
      profileRoot: f.profile,
      lakeDb: lake,
      refsDir: refs,
    };
    const result = syncWarehouse(options);
    assert.equal(result.counts?.dim_projects, 1);
    assert.equal(result.counts?.dim_outputs, 2);
    assert.equal(result.counts?.dim_content_items, 1);
    assert.deepEqual(fs.readFileSync(f.reels), before);
    assert.equal(fs.statSync(f.reels).mtimeMs, stat.mtimeMs);
    assert.equal(fs.statSync(f.reels).mode, stat.mode);
    const db = readOnly(f.dbPath, true);
    const old = rows(db, "dim_content_items");
    assert.equal(old[0].project_id, "demo-project");
    assert.equal(rows(db, "v_content_metric_latest")[0].status, "failed");
    assert.equal(rows(db, "v_agents_project_cost_roi").length, 1);
    assert.equal(rows(db, "v_agents_project_cost_roi")[0].financial_roi, null);
    const map = catalog(db);
    assert.equal(map.tables.length, 34);
    for (const q of map.queries) db.prepare(q.example_sql).all();
    const again = syncWarehouse(options);
    assert.notEqual(again.buildId, result.buildId);
    assert.deepEqual(rows(db, "dim_content_items"), old);
    db.close();
    const bytes = fs.readFileSync(f.dbPath);
    assert.throws(() =>
      syncWarehouse({
        ...options,
        beforeRename: () => {
          throw new Error("disk full");
        },
      }),
    );
    assert.deepEqual(fs.readFileSync(f.dbPath), bytes);
    fs.unlinkSync(lake);
    assert.throws(
      () => syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile }),
      /missing/,
    );
    assert.deepEqual(fs.readFileSync(f.dbPath), bytes);
    assert.equal(fs.statSync(f.dbPath).mode & 0o777, 0o600);
    assert.equal(
      fs.readdirSync(path.dirname(f.dbPath)).filter((n) => n.includes(".tmp"))
        .length,
      0,
    );
  } finally {
    f.cleanup();
  }
});
test("identity, path precedence, links, source overlap and exclusive writer", () => {
  const f = fixture();
  try {
    assert.equal(
      referenceIdentity(
        "https://blog.naver.com/PostView.naver?blogId=demo_blog&logNo=123",
      ).refId,
      referenceIdentity("https://m.blog.naver.com/demo_blog/123").refId,
    );
    assert.equal(
      referenceIdentity(
        "https://instagram.com/creator_demo/reel/DEMO001/?igsh=abc",
      ).refId,
      referenceIdentity("https://www.instagram.com/reel/DEMO001/").refId,
    );
    assert.throws(() =>
      referenceIdentity("https://example.com/a?access_token=secret"),
    );
    assert.equal(
      resolveDbPath(
        f.profile,
        "explicit.sqlite",
        { REELS_WAREHOUSE_PATH: "env.sqlite" },
        f.root,
      ),
      path.join(f.root, "explicit.sqlite"),
    );
    assert.throws(() => validatePaths(f.reels, [f.reels]));
    const link = path.join(f.root, "link.sqlite");
    fs.linkSync(f.reels, link);
    assert.throws(() => validatePaths(link, [f.reels]));
    fs.unlinkSync(link);
    fs.symlinkSync(f.reels, link);
    assert.throws(() => validatePaths(link));
    assert.throws(() =>
      validatePaths(path.join(f.sources, "warehouse.sqlite"), [f.sources]),
    );
    const release = lock(f.dbPath);
    assert.throws(
      () => lock(f.dbPath),
      (e) => (e as any).kind === "busy",
    );
    release();
    fs.writeFileSync(f.dbPath + ".lock", JSON.stringify({ pid: 2147483647 }));
    lock(f.dbPath)();
    assert.deepEqual(statusWarehouse(f.dbPath), { exists: false });
  } finally {
    f.cleanup();
  }
});
test("blog directory adapter reads paragraph runs and report titles", () => {
  const f = fixture();
  try {
    const refs = path.join(f.sources, "refs");
    fs.mkdirSync(refs);
    fs.writeFileSync(
      path.join(refs, "reference-structures.json"),
      JSON.stringify([
        {
          name: "Demo",
          url: "https://blog.naver.com/demo_blog/456",
          capturedAt: "2026-01-02T00:00:00Z",
          blocks: [
            {
              className: "se-image",
              paragraphs: [{ runs: [{ text: "복원된 합성 본문" }] }],
              images: [{}],
            },
          ],
        },
      ]),
    );
    fs.writeFileSync(
      path.join(refs, "restore-report.json"),
      JSON.stringify({
        entries: [
          {
            name: "Demo",
            title: {
              characters: 5,
              text: "복원 제목",
              fontFamily: "Demo",
              fontSize: 24,
            },
            warnings: ["synthetic_restore_warning"],
          },
        ],
      }),
    );
    const registerRestorationDirInReelsSqlite = () => {
      const source = new (requireSqlite().DatabaseSync)(f.reels);
      source
        .prepare("INSERT INTO blog_references VALUES (?,?,?,?)")
        .run("restore-demo", refs, 0, "demo-project");
      source.close();
    };
    registerRestorationDirInReelsSqlite();
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const db = readOnly(f.dbPath, true);
    try {
      const r = rows(db, "dim_references")[0];
      assert.equal(r.project_id, "demo-project");
      assert.equal(r.title, "복원 제목");
      assert.equal(r.photo_count, 1);
      assert.equal(r.summary, null);
      assert.deepEqual(JSON.parse(r.raw_metrics_json).warnings, [
        "synthetic_restore_warning",
      ]);
      assert.ok(
        !rows(db, "unstructured_docs").some((d) =>
          d.body.includes("synthetic_restore_warning"),
        ),
      );
      assert.match(
        rows(db, "unstructured_docs").find((r) => r.ownership === "reference")!
          .body,
        /복원된 합성 본문/,
      );
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});

test("blog restoration directories with empty warnings or missing restore-report sync cleanly", () => {
  const f = fixture();
  try {
    const cleanDir = path.join(f.sources, "blog-clean");
    const noReportDir = path.join(f.sources, "blog-no-report");
    fs.mkdirSync(cleanDir);
    fs.mkdirSync(noReportDir);
    fs.writeFileSync(
      path.join(cleanDir, "reference-structures.json"),
      JSON.stringify([
        {
          name: "Clean",
          url: "https://blog.naver.com/creator_demo/20001",
          capturedAt: "2026-01-03T00:00:00Z",
          blocks: [{ paragraphs: [{ runs: [{ text: "경고 없는 본문" }] }], images: [] }],
        },
      ]),
    );
    fs.writeFileSync(
      path.join(cleanDir, "restore-report.json"),
      JSON.stringify({
        entries: [
          {
            name: "Clean",
            title: { characters: 6, text: "경고 없는 제목", fontFamily: "Demo", fontSize: 20 },
            warnings: [],
          },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(noReportDir, "reference-structures.json"),
      JSON.stringify([
        {
          name: "NoReport",
          url: "https://blog.naver.com/creator_demo/20002",
          capturedAt: "2026-01-04T00:00:00Z",
          blocks: [{ paragraphs: [{ runs: [{ text: "리포트 없는 본문" }] }], images: [{}] }],
        },
      ]),
    );
    const source = new (requireSqlite().DatabaseSync)(f.reels);
    source
      .prepare("INSERT INTO blog_references VALUES (?,?,?,?)")
      .run("restore-clean", cleanDir, 0, null);
    source
      .prepare("INSERT INTO blog_references VALUES (?,?,?,?)")
      .run("restore-no-report", noReportDir, 1, null);
    source.close();
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const db = readOnly(f.dbPath, true);
    try {
      const refs = rows(db, "dim_references").sort((a, b) =>
        String(a.source_url).localeCompare(String(b.source_url)),
      );
      assert.equal(refs.length, 2);
      assert.equal(refs[0].title, "경고 없는 제목");
      assert.equal(refs[0].raw_metrics_json, "{}");
      assert.equal(refs[1].title, "NoReport");
      assert.equal(refs[1].raw_metrics_json, "{}");
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("WAL source snapshot leaves DB/WAL/SHM bytes and permissions unchanged", macOnly("sandbox-exec enforces the read-only source"), () => {
  const f = fixture();
  try {
    const { DatabaseSync } = requireSqlite();
    const openProductionWriter = new DatabaseSync(f.reels);
    try {
      openProductionWriter.exec(
        "PRAGMA journal_mode=WAL; UPDATE projects SET title='WAL demo' WHERE id='demo-project'",
      );
      const files = [f.reels, f.reels + "-wal", f.reels + "-shm"];
      const before = files.map((p) => ({
        bytes: fs.readFileSync(p),
        mode: fs.statSync(p).mode,
        mtime: fs.statSync(p).mtimeMs,
      }));
      syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
      files.forEach((p, i) => {
        assert.deepEqual(fs.readFileSync(p), before[i].bytes);
        assert.equal(fs.statSync(p).mode, before[i].mode);
        assert.equal(fs.statSync(p).mtimeMs, before[i].mtime);
      });
      const db = readOnly(f.dbPath, true);
      try {
        assert.equal(rows(db, "dim_projects")[0].title, "WAL demo");
      } finally {
        db.close();
      }
    } finally {
      openProductionWriter.close();
    }
  } finally {
    f.cleanup();
  }
});
import { sqlite as requireSqlite } from "../../src/backend/warehouse/sqlite";
import { macOnly } from "../fixtures/platform";
test("benchmark cohorts deduplicate reference observations and ROI avoids output multiplication", async () => {
  const f = fixture();
  try {
    const lake = path.join(f.sources, "lake.sqlite");
    lakeFixture(lake);
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, lakeDb: lake });
    const { ingestReference } = await import(
      "../../src/backend/warehouse/ingest"
    );
    for (let n = 1; n <= 3; n++)
      for (let observation = 1; observation <= 2; observation++) {
        const input = reference({ event_id: `ref-${n}-${observation}` });
        input.reference.source_url = `https://www.instagram.com/reel/REF${n}/`;
        input.metrics[0].value = 100 * n;
        input.metrics[0].observed_at = `2026-01-02T0${observation}:00:00Z`;
        await ingestReference(f.dbPath, input);
      }
    const db = readOnly(f.dbPath, true);
    try {
      const b = rows(db, "v_agents_content_benchmark")[0];
      assert.equal(b.benchmark_n, 3);
      assert.equal(b.reference_mean, 200);
      assert.equal(b.relative_to_reference, 0.5);
      assert.equal(rows(db, "v_agents_project_cost_roi").length, 1);
      assert.equal(rows(db, "v_agents_reference_playbook").length, 3);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});

test("structured accounts/board sources preserve unobserved metrics and canonical dedup", () => {
  const f = fixture();
  try {
    const refs = path.join(f.sources, "refs");
    fs.mkdirSync(refs);
    fs.writeFileSync(
      path.join(refs, "accounts-reels.json"),
      JSON.stringify([
        {
          account: "creator_demo",
          url: "https://www.instagram.com/reel/REF_BOARD/",
          views: 1200,
          first_caption_overlay: "합성 훅",
          opening_type: "question",
        },
      ]),
    );
    fs.writeFileSync(
      path.join(refs, "source-board.json"),
      JSON.stringify({
        updatedAt: "2026-01-02T00:00:00Z",
        units: [
          {
            title: "합성 소재",
            refs: [
              {
                url: "https://instagram.com/reel/REF_BOARD/?utm_source=demo",
                hook: "새 훅",
                metric: "약 1만",
              },
            ],
          },
        ],
      }),
    );
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, refsDir: refs });
    const db = readOnly(f.dbPath, true);
    try {
      assert.equal(rows(db, "dim_references").length, 1);
      assert.equal(rows(db, "fact_reference_metrics").length, 0);
      assert.match(rows(db, "dim_references")[0].raw_metrics_json, /약 1만/);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});


test("checkpointed WAL reads without sidecars or source mutation; either incomplete sidecar pair fails closed", () => {
  const f = fixture();
  try {
    const db = new (requireSqlite().DatabaseSync)(f.reels);
    db.exec(
      "PRAGMA journal_mode=WAL; UPDATE projects SET title='Closed WAL demo'",
    );
    db.close();
    assert.equal(fs.existsSync(f.reels + "-wal"), false);
    assert.equal(fs.existsSync(f.reels + "-shm"), false);
    const before = fs.readFileSync(f.reels),
      stat = fs.statSync(f.reels);
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const warehouse = readOnly(f.dbPath, true);
    try {
      assert.equal(rows(warehouse, "dim_projects")[0].title, "Closed WAL demo");
    } finally {
      warehouse.close();
    }
    assert.deepEqual(fs.readFileSync(f.reels), before);
    assert.equal(fs.statSync(f.reels).mtimeMs, stat.mtimeMs);
    assert.equal(fs.statSync(f.reels).mode, stat.mode);
    const built = fs.readFileSync(f.dbPath);
    for (const suffix of ["-wal", "-shm"]) {
      assert.equal(fs.existsSync(f.reels + suffix), false);
      fs.writeFileSync(f.reels + suffix, "incomplete");
      assert.throws(
        () => syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile }),
        (e: any) => e.code === "SOURCE_SNAPSHOT_UNAVAILABLE",
      );
      assert.deepEqual(fs.readFileSync(f.dbPath), built);
      fs.unlinkSync(f.reels + suffix);
    }
  } finally {
    f.cleanup();
  }
});

test("catalog formulas execute on their sources with milliseconds converted, explicit view types and examples", async () => {
  const { validateDatabase } = await import(
    "../../src/backend/warehouse/build"
  );
  const f = fixture();
  try {
    const lake = path.join(f.sources, "lake.sqlite");
    lakeFixture(lake);
    const source = new (requireSqlite().DatabaseSync)(lake);
    for (const [metric, value] of [
      ["reach", 100],
      ["saved", 5],
      ["likes", 10],
      ["comments", 3],
      ["shares", 2],
      ["avg_watch_time_ms", 10000],
    ] as const)
      source
        .prepare(
          "INSERT INTO metric_observations SELECT platform,scope,subject_id,?,?,unit,basis,?,'ok',observed_at_utc,snapshot_id,age_hours,collection_method,ownership FROM metric_observations WHERE snapshot_id='snap-a' AND metric='views'",
        )
        .run(metric, metric, value);
    source.close();
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, lakeDb: lake });
    const db = new (requireSqlite().DatabaseSync)(f.dbPath);
    try {
      const metrics = rows(db, "agents_metrics");
      for (const m of metrics)
        db.prepare(
          `SELECT (${m.formula_sql}) value FROM (${m.source_sql})`,
        ).all();
      for (const [name, expected] of [
        ["save_rate_pct", 5],
        ["engagement_rate_pct", 20],
        ["retention_pct_of_duration", 50],
      ] as const) {
        const m = metrics.find((r) => r.metric_name === name)!;
        assert.equal(
          db
            .prepare(
              `SELECT (${m.formula_sql}) value FROM (${m.source_sql}) WHERE snapshot_id='snap-a'`,
            )
            .get()!.value,
          expected,
        );
      }
      const columns = rows(db, "agents_columns");
      for (const [name, type] of [
        ["rn", "INTEGER"],
        ["relative_to_reference", "REAL"],
        ["benchmark_n", "INTEGER"],
        ["session_count", "INTEGER"],
      ])
        assert.ok(
          columns
            .filter((r) => r.column_name === name)
            .every((r) => r.data_type === type),
          name,
        );
      for (const name of [
        "metric",
        "basis",
        "cohort",
        "comparison_status",
        "usage_status",
        "attribution_method",
        "cost_status",
        "mapping_status",
      ])
        assert.ok(
          columns
            .filter((r) => r.column_name === name)
            .every((r) => JSON.parse(r.example_value).length > 0),
          name,
        );
      db.exec(
        "UPDATE agents_metrics SET formula_sql='missing_formula_column' WHERE metric_name='save_rate_pct'",
      );
      assert.throws(() => validateDatabase(db), /missing_formula_column/);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});


test("owned cohorts choose nearest center, latest tie, and match unknown dimensions only to unknown dimensions", async () => {
  const { ingestReference } = await import(
    "../../src/backend/warehouse/ingest"
  );
  const f = fixture();
  try {
    const lake = path.join(f.sources, "lake.sqlite");
    lakeFixture(lake);
    const source = new (requireSqlite().DatabaseSync)(lake);
    source.exec("UPDATE media_dim SET topic=NULL,hook_family=NULL");
    for (const [snapshot, age, value, time] of [
      ["snap-c", 25, 900, "2026-01-02T02:00:00Z"],
      ["snap-d", 24, 120, "2026-01-02T01:00:00Z"],
    ])
      source
        .prepare(
          "INSERT INTO metric_observations SELECT platform,scope,subject_id,metric,native_metric,unit,basis,?,'ok',?,?,?,collection_method,ownership FROM metric_observations WHERE snapshot_id='snap-a'",
        )
        .run(value, time, snapshot, age);
    source.close();
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, lakeDb: lake });
    for (let i = 0; i < 4; i++) {
      const input = reference({ event_id: `cohort-${i}` });
      Object.assign(input.reference, {
        source_url: `https://www.instagram.com/reel/COHORT${i}/`,
        topic: null,
        hook_family: i === 3 ? "question" : null,
      });
      await ingestReference(f.dbPath, input);
    }
    const db = readOnly(f.dbPath, true);
    try {
      const cohort = rows(db, "v_agents_content_benchmark");
      assert.equal(cohort.length, 1);
      assert.equal(cohort[0].snapshot_id, "snap-d");
      assert.equal(cohort[0].value, 120);
      assert.equal(cohort[0].benchmark_n, 3);
      assert.equal(cohort[0].relative_to_reference, 1.2);
      assert.equal(cohort[0].comparison_status, "comparable");
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});


test("sync rebuilds older schema using saved sources, ingest requests sync, newer schema is never overwritten", async () => {
  const { ingestReference, SCHEMA_VERSION } = await import(
    "../../src/backend/warehouse"
  );
  const f = fixture();
  try {
    const lake = path.join(f.sources, "lake.sqlite");
    lakeFixture(lake);
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, lakeDb: lake });
    await ingestReference(f.dbPath, reference());
    let db = new (requireSqlite().DatabaseSync)(f.dbPath);
    db.exec(
      `PRAGMA user_version=${SCHEMA_VERSION - 1}; ALTER TABLE agents_metrics DROP COLUMN source_sql;`,
    );
    db.close();
    const journal = fs.readFileSync(f.dbPath + ".sources/references.jsonl");
    await assert.rejects(
      ingestReference(f.dbPath, reference({ event_id: "next" })),
      /run reels warehouse sync/,
    );
    assert.deepEqual(
      fs.readFileSync(f.dbPath + ".sources/references.jsonl"),
      journal,
    );
    const result = syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    assert.equal(result.schemaVersion, SCHEMA_VERSION);
    assert.equal(result.counts?.dim_content_items, 1);
    assert.equal(result.counts?.dim_references, 1);
    db = new (requireSqlite().DatabaseSync)(f.dbPath);
    db.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`);
    db.close();
    const newer = fs.readFileSync(f.dbPath);
    assert.throws(
      () => syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile }),
      /newer/,
    );
    await assert.rejects(
      ingestReference(f.dbPath, reference({ event_id: "next" })),
      /newer/,
    );
    assert.deepEqual(fs.readFileSync(f.dbPath), newer);
    assert.deepEqual(
      fs.readFileSync(f.dbPath + ".sources/references.jsonl"),
      journal,
    );
  } finally {
    f.cleanup();
  }
});

test("sync removes orphan temporary files under lock and keeps warnings scoped to their source", async () => {
  const f = fixture();
  try {
    const orphan = path.join(
      path.dirname(f.dbPath),
      `.${path.basename(f.dbPath)}-00000000-0000-4000-8000-000000000000.tmp`,
    );
    const siblingTemp = path.join(
      path.dirname(f.dbPath),
      ".other.sqlite-00000000-0000-4000-8000-000000000001.tmp",
    );
    fs.writeFileSync(orphan, "private copy", { mode: 0o600 });
    fs.writeFileSync(orphan + "-journal", "journal", { mode: 0o600 });
    fs.writeFileSync(siblingTemp, "sibling", { mode: 0o600 });
    const refs = path.join(f.sources, "refs");
    fs.mkdirSync(refs);
    fs.writeFileSync(
      path.join(refs, "accounts-reels.json"),
      JSON.stringify([
        { url: "https://www.instagram.com/reel/WARN001/", views: 10 },
      ]),
    );
    const result = syncWarehouse({
      dbPath: f.dbPath,
      profileRoot: f.profile,
      refsDir: refs,
    });
    assert.equal(fs.existsSync(orphan), false);
    assert.equal(fs.existsSync(orphan + "-journal"), false);
    assert.equal(fs.existsSync(siblingTemp), true);
    assert.deepEqual(
      JSON.parse(
        result.sources!.find((s) => s.source_id === "refsDir")!.warnings_json,
      ),
      ["reference_metrics_time_unknown"],
    );
    for (const source of result.sources!.filter(
      (s) => s.source_id !== "refsDir",
    ))
      assert.deepEqual(JSON.parse(source.warnings_json), []);
  } finally {
    f.cleanup();
  }
});

test("Instagram reel, reels, p and tv URL variants share native identity", () => {
  const ids = ["reel", "reels", "p", "tv"].map((kind) =>
    referenceIdentity(`https://www.instagram.com/${kind}/DEMO001/?igsh=demo`),
  );
  assert.ok(
    ids.every((id) => id.nativeId === "DEMO001" && id.refId === ids[0].refId),
  );
  assert.equal(ids[0].url, ids[1].url);
});

test("owned YouTube and Naver Clip items keep their own entity type instead of owned_reel", () => {
  const f = fixture();
  try {
    const lake = path.join(f.sources, "lake.sqlite");
    lakeFixture(lake);
    const source = new (requireSqlite().DatabaseSync)(lake);
    source.exec(`INSERT INTO media_dim(platform,native_id,account_id,ownership,permalink,title,published_at_utc) VALUES
 ('youtube','yt-demo','channel_demo','owned','https://www.youtube.com/watch?v=yt-demo','Demo long video','2026-01-01T00:00:00Z'),
 ('naver_clip','clip-demo','creator_demo','owned','https://clip.naver.com/clips/clip-demo','Demo clip video','2026-01-01T00:00:00Z'),
 ('threads','th-demo','creator_demo','owned','https://www.threads.net/t/th-demo','Demo thread post','2026-01-01T00:00:00Z');
 INSERT INTO metric_observations VALUES ('youtube','media','yt-demo','views','views','count','cumulative',7000,'ok','2026-01-02T00:00:00Z','snap-y',24,'api','owned');`);
    source.close();
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, lakeDb: lake });
    const db = readOnly(f.dbPath, true);
    try {
      assert.deepEqual(
        db
          .prepare(
            "SELECT channel,entity_type FROM unstructured_docs WHERE doc_id LIKE 'content:%' ORDER BY channel",
          )
          .all()
          .map((r: any) => `${r.channel}:${r.entity_type}`),
        [
          "clip:owned_clip",
          "reels:owned_reel",
          "threads:owned_content",
          "youtube:owned_youtube",
        ],
      );
      assert.equal(
        db
          .prepare(
            `SELECT sum(m.value) AS views FROM unstructured_docs d
 JOIN v_content_metric_latest m ON m.content_key=d.entity_id
 WHERE d.entity_type='owned_reel' AND m.metric='views' AND m.status='ok'`,
          )
          .get()!.views,
        null,
        "the reel's latest observation failed; YouTube views must not fill the reel total",
      );
    } finally {
      db.close();
    }
    const search = readOnly(f.dbPath, true);
    try {
      const reels = searchWarehouse(search, "Demo", {
        entityType: "owned_reel",
      });
      assert.deepEqual(
        reels.results.map((r: any) => r.channel),
        ["reels"],
      );
      const youtube: any = searchWarehouse(search, "Demo", {
        entityType: "owned_youtube",
        include: ["metrics"],
      });
      assert.equal(youtube.results.length, 1);
      assert.equal(youtube.results[0].entity_table, "dim_content_items");
      assert.equal(youtube.results[0].metrics[0].value, 7000);
      assert.equal(
        searchWarehouse(search, "Demo", { entityType: "owned_clip" }).results
          .length,
        1,
      );
    } finally {
      search.close();
    }
  } finally {
    f.cleanup();
  }
});
