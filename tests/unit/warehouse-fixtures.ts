import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sqlite } from "../../src/shared/lib/warehouse/sqlite";
import { applySchema } from "../../src/shared/lib/store/schema";
export function fixture() {
  const root = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), "warehouse-test-"),
  );
  const profile = path.join(root, "profile"),
    sources = path.join(root, "sources"),
    out = path.join(root, "output");
  for (const p of [profile, sources, out]) fs.mkdirSync(p);
  const reels = path.join(profile, "reels.sqlite"),
    dbPath = path.join(out, "warehouse.sqlite");
  const db = new (sqlite().DatabaseSync)(reels);
  applySchema(db);
  db.prepare("INSERT INTO projects VALUES (?,?,?,?,?,?,?)").run(
    "demo-project",
    0,
    "reel",
    "합성 여행 이야기",
    "prepare",
    "2026-01-01",
    JSON.stringify({
      resources: [{ path: path.join(sources, "project"), role: "research" }],
    }),
  );
  for (const channel of ["instagram", "blog"])
    db.prepare("INSERT INTO outputs VALUES (?,?,?,?,?,?,?)").run(
      "demo-project",
      channel,
      0,
      "published",
      JSON.stringify({
        url:
          channel === "instagram"
            ? "https://www.instagram.com/reel/DEMO001/"
            : "https://blog.naver.com/demo_blog/123",
        publishedAt: "2026-01-01",
      }),
      "2026-01-01T00:00:00Z",
      1,
    );
  db.prepare(
    `INSERT INTO workflow_runs(id,project_id,channel,origin,title,definition,definition_title,status,stage,step_id,
       step_title,waiting_on,blocked_reason,workspace,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    "demo-run",
    "demo-project",
    "blog",
    "runtime",
    "Demo run",
    "demo",
    null,
    "running",
    "review",
    null,
    null,
    null,
    null,
    path.join(sources, "project"),
    "2026-01-01T00:00:00Z",
    "2026-01-02T00:00:00Z",
  );
  db.close();
  return {
    root,
    profile,
    sources,
    dbPath,
    reels,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
export const reference = (overrides: Record<string, any> = {}) => ({
  schema_version: 1,
  event_id: "demo-event",
  reference: {
    channel: "reels",
    platform: "instagram",
    source_url: "https://www.instagram.com/reel/REF001/",
    collected_at: "2026-01-02T00:00:00Z",
    title: "여행지에서 먹는 초밥",
    summary: "맛있는 초밥집과 English Hook",
    topic: "travel",
    hook_family: "question",
    takeaways_json: ["식감으로 시작하기"],
    tags: ["여행"],
  },
  metrics: [
    {
      metric: "views",
      native_metric: "views",
      unit: "count",
      basis: "cumulative",
      value: 100,
      status: "ok",
      observed_at: "2026-01-02T00:00:00Z",
      collection_method: "manual",
      age_hours: 24,
    },
  ],
  ...overrides,
});
export function writeLines(file: string, data: unknown[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data.map((r) => JSON.stringify(r)).join("\n") + "\n");
}
export function lakeFixture(file: string) {
  const db = new (sqlite().DatabaseSync)(file);
  db.exec(`PRAGMA user_version=2;
 CREATE TABLE media_dim(platform TEXT,native_id TEXT,account_id TEXT,ownership TEXT,permalink TEXT,title TEXT,topic TEXT,hook_family TEXT,published_at_utc TEXT,duration_sec REAL,caption_full TEXT);
 INSERT INTO media_dim VALUES ('instagram','native-demo','creator_demo','owned','https://www.instagram.com/reel/DEMO001/','Demo content','travel','question','2026-01-01T00:00:00Z',20,'초밥을 찾아 떠나는 여행');
 CREATE TABLE content_channel_map(content_id TEXT,platform TEXT,native_id TEXT,account_id TEXT,url TEXT);
 INSERT INTO content_channel_map VALUES ('different-id','instagram','native-demo','creator_demo','https://www.instagram.com/reel/DEMO001/');
 CREATE TABLE metric_observations(platform TEXT,scope TEXT,subject_id TEXT,metric TEXT,native_metric TEXT,unit TEXT,basis TEXT,value REAL,status TEXT,observed_at_utc TEXT,snapshot_id TEXT,age_hours REAL,collection_method TEXT,ownership TEXT);
 INSERT INTO metric_observations VALUES ('instagram','media','native-demo','views','views','count','cumulative',100,'ok','2026-01-02T00:00:00Z','snap-a',24,'api','owned');
 INSERT INTO metric_observations VALUES ('instagram','media','native-demo','views','views','count','cumulative',NULL,'failed','2026-01-03T00:00:00Z','snap-b',48,'api','owned');
 CREATE TABLE account_daily(platform TEXT,account_id TEXT,date_kst TEXT,source_tz TEXT,window_start_utc TEXT,window_end_utc TEXT,is_partial_day INTEGER,profile_views INTEGER,profile_views_status TEXT,follows INTEGER,unfollows INTEGER,net_follows INTEGER,follows_status TEXT,observed_at_utc TEXT);
 INSERT INTO account_daily VALUES ('instagram','creator_demo','2026-01-02','Asia/Seoul',NULL,NULL,0,10,'ok',3,1,2,'ok','2026-01-03T00:00:00Z');`);
  db.close();
}

export function blogRestorationFixture(
  f: ReturnType<typeof fixture>,
  blocks: Record<string, unknown>[],
  seedPhotos?: number,
) {
  const refs = path.join(f.sources, "seeds");
  const restoration = path.join(f.sources, "restoration");
  fs.mkdirSync(refs);
  fs.mkdirSync(restoration);
  const url = "https://blog.naver.com/demo_blog/456";
  fs.writeFileSync(path.join(restoration, "reference-structures.json"), JSON.stringify([{
    name: "Folder name", url, capturedAt: "2026-01-02T00:00:00Z", blocks,
  }]));
  if (seedPhotos !== undefined)
    writeLines(path.join(refs, "blog.jsonl"), [{
      schema_version: 1,
      reference: {
        channel: "blog", platform: "naver_blog", source_url: url,
        collected_at: "2026-01-02T00:00:00Z", title: "Seed title",
        photo_count: seedPhotos,
      },
    }]);
  const source = new (sqlite().DatabaseSync)(f.reels);
  source.prepare("INSERT INTO blog_references VALUES (?,?,?,?)")
    .run("restore-demo", restoration, 0, "demo-project");
  source.close();
  return refs;
}
