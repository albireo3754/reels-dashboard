import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readMonitoring } from "../../src/backend/insights/monitoring";
import { SCHEMA_VERSION, sqlite } from "../../src/backend/warehouse";
import { axisTicks, dailyGains, dailyParts, dailyValues, dayRange, daysBehind, monitoringRange, summarizeSeries, weekOverWeek } from "../../src/domain/insights/monitoring";

const days = dayRange("2026-01-05", 5);
test("a range ends on the given day and an unknown length falls back to 30", () => {
  assert.deepEqual(days, ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05"]);
  assert.equal(monitoringRange(90), 90);
  assert.equal(monitoringRange("90"), 30);
});
test("a day without a reading is empty, not zero", () => {
  const points = dailyValues([{ day: "2026-01-02", value: 3 }, { day: "2026-01-02", value: 4 }, { day: "2025-12-01", value: 9 }], days);
  assert.deepEqual(points.map((p) => p.value), [null, 7, null, null, null]);
  assert.deepEqual(summarizeSeries(points), { total: 7, average: 7, latest: { day: "2026-01-02", value: 7 }, measured: 1 });
});
test("lifetime counters become daily gains without dumping an old item's history on its first day", () => {
  const seenBeforeRange = [
    { key: "old", day: "2025-12-31", value: 100, publishedDay: "2025-11-01" },
    { key: "old", day: "2026-01-02", value: 130, publishedDay: "2025-11-01" },
    { key: "old", day: "2026-01-02", value: 120, publishedDay: "2025-11-01" },
    { key: "old", day: "2026-01-04", value: 125, publishedDay: "2025-11-01" },
  ];
  const publishedDayBeforeFirstReading = [
    { key: "new", day: "2026-01-03", value: 40, publishedDay: "2026-01-02" },
    { key: "new", day: "2026-01-04", value: 55, publishedDay: "2026-01-02" },
  ];
  const firstReadLongAfterPublishing = [
    { key: "late", day: "2026-01-04", value: 9000, publishedDay: "2025-06-01" },
    { key: "late", day: "2026-01-05", value: 9010, publishedDay: "2025-06-01" },
  ];
  const points = dailyGains([...seenBeforeRange, ...publishedDayBeforeFirstReading, ...firstReadLongAfterPublishing], days);
  const gainSpanningUnreadDay = null;
  assert.deepEqual(points.map((p) => p.value), [null, gainSpanningUnreadDay, 40, 15, 10]);
});
test("parts keep one line per item, largest first, and drop items with nothing", () => {
  const row = (key: string, day: string, value: number) => ({ key, label: `글 ${key}`, day, value });
  const parts = dailyParts([row("a", "2026-01-02", 1), row("b", "2026-01-02", 2), row("b", "2026-01-04", 3), row("c", "2026-01-02", 0)], days);
  assert.deepEqual(parts.map((p) => [p.label, p.points.map((x) => x.value)]), [["글 b", [null, 2, null, 3, null]], ["글 a", [null, 1, null, null, null]]]);
});
test("a week is compared only when both weeks were mostly measured, and silence is counted from the last day", () => {
  const fortnight = dayRange("2026-01-14", 14);
  const points = (values: (number | null)[]) => fortnight.map((day, i) => ({ day, value: values[i] }));
  const steady = points([10, 10, 10, 10, 10, 10, 10, 20, 20, 20, 20, 20, null, null]);
  assert.deepEqual(weekOverWeek(steady), { recent: 20, before: 10 });
  assert.equal(daysBehind(steady), 2);
  const mostlyUnreadWeek = points([10, 10, 10, 10, 10, 10, 10, 20, 20, 20, null, null, null, null]);
  assert.equal(weekOverWeek(mostlyUnreadWeek), null);
  assert.equal(daysBehind(points(fortnight.map(() => null))), null);
});
test("axis values are round, cover the data and include zero", () => {
  assert.deepEqual(axisTicks(0, 87), [0, 25, 50, 75, 100]);
  assert.deepEqual(axisTicks(-3, 9), [-5, 0, 5, 10]);
  assert.deepEqual(axisTicks(0, 0), [0, 1]);
});

function warehouse() {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "monitoring-test-"));
  const file = path.join(dir, "warehouse.sqlite");
  const db = new (sqlite().DatabaseSync)(file);
  db.exec(`
    CREATE TABLE dim_content_items (content_key TEXT PRIMARY KEY, platform TEXT, published_at TEXT, title TEXT);
    CREATE TABLE fact_content_metrics (content_key TEXT, metric TEXT, basis TEXT, value REAL, status TEXT, observed_at TEXT, source_day TEXT);
    CREATE TABLE fact_account_daily (platform TEXT, date_kst TEXT, is_partial_day INTEGER, profile_views INTEGER, profile_views_status TEXT, net_follows INTEGER, follows_status TEXT);
    CREATE TABLE fact_ai_sessions (usage_date_kst TEXT, total_tokens INTEGER);
    INSERT INTO dim_content_items VALUES ('b1','naver_blog','2026-01-01T00:00:00Z','식당 글'),('b2','naver_blog','2026-01-01T00:00:00Z','다른 글'),('r1','instagram','2025-10-01T00:00:00Z','릴스');
    INSERT INTO fact_content_metrics VALUES
      ('b1','views','day',12,'ok','2026-01-04T01:00:00Z','2026-01-03'),
      ('b1','views','day',15,'ok','2026-01-05T01:00:00Z','2026-01-03'),
      ('b1','views','day',null,'not_observed','2026-01-05T01:00:00Z','2026-01-04'),
      ('b1','place_inflows','day',4,'ok','2026-01-05T01:00:00Z','2026-01-03'),
      ('b1','place_inflows','day',6,'ok','2026-01-05T01:00:00Z','2026-01-04'),
      ('b2','place_inflows','day',0,'ok','2026-01-05T01:00:00Z','2026-01-03'),
      ('r1','views','lifetime',480,'ok','2026-01-02T16:00:00Z',null),
      ('r1','views','lifetime',500,'ok','2026-01-03T16:00:00Z',null),
      ('r1','views','lifetime',560,'ok','2026-01-04T16:00:00Z',null);
    INSERT INTO fact_account_daily VALUES
      ('instagram','2026-01-04',0,21,'ok',-2,'ok'),
      ('instagram','2026-01-05',1,3,'ok',1,'ok');
    INSERT INTO fact_ai_sessions VALUES ('2026-01-04',1000),('2026-01-04',234),('2026-01-05',7);
    PRAGMA user_version=${SCHEMA_VERSION};`);
  db.close();
  return { dir, file };
}
test("the warehouse is read per day in Korea, a partial day is left out and nothing is written", () => {
  const { dir, file } = warehouse();
  try {
    const before = fs.statSync(file).mtimeMs;
    const data = readMonitoring(dir, { days: 14, dbPath: file, now: Date.parse("2026-01-05T03:00:00Z") });
    const last = (id: string, n: number) => data.series.find((s) => s.id === id)!.points.slice(-n).map((p) => p.value);
    assert.equal(data.issue, undefined);
    assert.deepEqual(last("blog-views", 3), [15, null, null]);
    assert.deepEqual(last("blog-place-inflows", 3), [4, 6, null]);
    const aWeekPlusTheMondayItself = 8;
    assert.ok(data.series.find((s) => s.id === "blog-place-inflows")!.lateAfterDays! > aWeekPlusTheMondayItself);
    const postsThatGainedAnything = data.series.find((s) => s.id === "blog-place-inflows")!.parts!;
    assert.deepEqual(postsThatGainedAnything.map((p) => [p.key, p.label]), [["b1", "식당 글"]]);
    const gainsDatedTheKstDayAfter1600Utc = [null, 20, 60];
    assert.deepEqual(last("reels-views", 3), gainsDatedTheKstDayAfter1600Utc);
    assert.deepEqual(last("instagram-profile", 2), [21, null]);
    assert.deepEqual(last("instagram-follows", 2), [-2, null]);
    const todayIsStillRunning = null;
    assert.deepEqual(last("ai-tokens", 2), [1234, todayIsStillRunning]);
    assert.equal(fs.statSync(file).mtimeMs, before);
    assert.deepEqual(fs.readdirSync(dir), ["warehouse.sqlite"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
test("no warehouse, a wrong schema and the demo all answer without throwing", () => {
  const { dir, file } = warehouse();
  try {
    assert.match(readMonitoring(dir, { dbPath: path.join(dir, "none.sqlite") }).issue!, /warehouse sync/);
    const db = new (sqlite().DatabaseSync)(file);
    db.exec("PRAGMA user_version=1");
    db.close();
    const old = readMonitoring(dir, { dbPath: file });
    assert.deepEqual(old.series, []);
    assert.match(old.issue!, /읽지 못했어요/);
    const demo = readMonitoring(dir, { demo: true, days: 14 });
    assert.equal(demo.issue, "예시 데이터");
    assert.equal(demo.series[0].points.length, 14);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
