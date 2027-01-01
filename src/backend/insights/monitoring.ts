import { existsSync, statSync } from "node:fs";
import {
  dailyGains,
  dailyParts,
  dailyValues,
  dayRange,
  kstDay,
  monitoringRange,
  type Monitoring,
  type MonitoringSeries,
} from "../../domain/insights/monitoring";
import { readOnly, resolveDbPath, type DB } from "../warehouse";

type Row = Record<string, unknown>;
const all = (db: DB, sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args) as Row[];
const text = (v: unknown) => (v == null ? null : String(v));

/** Per-day counters of one platform's items; the largest reading of an item's day is the day's count. */
const itemDays = (db: DB, platform: string, metric: string, since: string) =>
  all(
    db,
    `SELECT day, SUM(value) value FROM (
       SELECT m.content_key, COALESCE(m.source_day, date(m.observed_at,'+9 hours')) day, MAX(m.value) value
       FROM fact_content_metrics m JOIN dim_content_items i USING(content_key)
       WHERE i.platform=? AND m.metric=? AND m.basis='day' AND m.status='ok'
       GROUP BY 1,2) WHERE day>=? GROUP BY day`,
    platform, metric, since,
  ).map((r) => ({ day: String(r.day), value: Number(r.value) }));

/** The same per-day counters kept apart by item, for a panel that can show one of them. */
const itemParts = (db: DB, platform: string, metric: string, since: string) =>
  all(
    db,
    `SELECT m.content_key key, MAX(i.title) title, m.source_day day, MAX(m.value) value
     FROM fact_content_metrics m JOIN dim_content_items i USING(content_key)
     WHERE i.platform=? AND m.metric=? AND m.basis='day' AND m.status='ok' AND m.source_day>=?
     GROUP BY 1,3`,
    platform, metric, since,
  ).map((r) => ({ key: String(r.key), label: text(r.title) ?? String(r.key), day: String(r.day), value: Number(r.value) }));

/** Every lifetime reading of one platform's items, so a gain can be taken against the day before the range. */
const lifetime = (db: DB, platform: string, metric: string) =>
  all(
    db,
    `SELECT m.content_key key, date(m.observed_at,'+9 hours') day, MAX(m.value) value,
            date(i.published_at,'+9 hours') published
     FROM fact_content_metrics m JOIN dim_content_items i USING(content_key)
     WHERE i.platform=? AND m.metric=? AND m.basis='lifetime' AND m.status='ok'
     GROUP BY 1,2`,
    platform, metric,
  ).map((r) => ({ key: String(r.key), day: String(r.day), value: Number(r.value), publishedDay: text(r.published) }));

type Panel = Omit<MonitoringSeries, "points">;
/** The panels in screen order. The example data draws the same ones, so the layout is checked at its real size. */
const panels = {
  blog: { id: "blog-views", group: "블로그", label: "글 조회수", unit: "회", note: "네이버 블로그 글별 일 조회수의 합" },
  place: { id: "blog-place-inflows", group: "블로그", label: "지도 유입", unit: "회",
    note: "네이버 플레이스(지도·식당 페이지)에서 글로 들어온 횟수. 지난주 값을 매주 월요일에 채워요", lateAfterDays: 9 },
  reels: { id: "reels-views", group: "Instagram", label: "릴스 조회 증가", unit: "회",
    note: "릴스별 누적 조회수가 전날보다 늘어난 양의 합(전날도 수집된 날만)" },
  profile: { id: "instagram-profile", group: "Instagram", label: "프로필 조회", unit: "회", note: "계정 프로필 조회수(수집이 끝난 날만)" },
  follows: { id: "instagram-follows", group: "Instagram", label: "순 팔로우", unit: "명", note: "팔로우에서 언팔로우를 뺀 수" },
  youtube: { id: "youtube-views", group: "YouTube", label: "영상 조회 증가", unit: "회",
    note: "영상별 공개 조회수가 전날보다 늘어난 양의 합(전날도 수집된 날만)" },
  tokens: { id: "ai-tokens", group: "AI", label: "토큰 사용량", unit: "토큰", note: "Claude·Codex 세션의 총 토큰(끝난 날만)" },
} satisfies Record<string, Panel>;

function read(db: DB, days: string[]): MonitoringSeries[] {
  const since = days[0], today = days.at(-1)!;
  const account = all(
    db,
    `SELECT date_kst day, SUM(CASE WHEN profile_views_status='ok' THEN profile_views END) views,
            SUM(CASE WHEN follows_status='ok' THEN net_follows END) follows
     FROM fact_account_daily WHERE platform='instagram' AND is_partial_day=0 AND date_kst>=? GROUP BY 1`,
    since,
  );
  const column = (name: string) =>
    account.filter((r) => r[name] != null).map((r) => ({ day: String(r.day), value: Number(r[name]) }));
  // Today is left out: the warehouse is built in the morning, so its few hours would draw as a collapse.
  const tokens = all(
    db,
    "SELECT usage_date_kst day, SUM(total_tokens) value FROM fact_ai_sessions WHERE usage_date_kst>=? AND usage_date_kst<? AND total_tokens IS NOT NULL GROUP BY 1",
    since, today,
  ).map((r) => ({ day: String(r.day), value: Number(r.value) }));
  const place = itemParts(db, "naver_blog", "place_inflows", since);
  return [
    { ...panels.blog, points: dailyValues(itemDays(db, "naver_blog", "views", since), days) },
    { ...panels.place, points: dailyValues(place, days), parts: dailyParts(place, days) },
    { ...panels.reels, points: dailyGains(lifetime(db, "instagram", "views"), days) },
    { ...panels.profile, points: dailyValues(column("views"), days) },
    { ...panels.follows, points: dailyValues(column("follows"), days) },
    { ...panels.youtube, points: dailyGains(lifetime(db, "youtube", "public_view_count"), days) },
    { ...panels.tokens, points: dailyValues(tokens, days) },
  ];
}

/** Two example posts whose days add up to the panel's own line. */
const examplePlaces = (first: MonitoringSeries, second: MonitoringSeries): MonitoringSeries => ({
  ...first,
  points: first.points.map((p, i) => ({ day: p.day, value: p.value === null ? null : p.value + (second.points[i].value ?? 0) })),
  parts: [
    { key: "example-1", label: "[예시 전집] 첫 번째 식당 글", points: first.points },
    { key: "example-2", label: "[예시 국밥] 두 번째 식당 글", points: second.points },
  ],
});

/** A made-up but steady shape, so the demo and background QA never open a real file. */
function example(days: string[]): Monitoring {
  const wave = (panel: Panel, scale: number, phase: number, shift = 0): MonitoringSeries => ({
    ...panel,
    points: days.map((day, i) => ({
      day,
      value: i % 11 === 7 ? null : Math.round(scale * (1 + 0.45 * Math.sin((i + phase) / 2.3) + i / (days.length * 2))) - shift,
    })),
  });
  return {
    builtAt: null,
    issue: "예시 데이터",
    series: [
      wave(panels.blog, 320, 0),
      examplePlaces(wave(panels.place, 24, 2), wave(panels.place, 16, 6)),
      wave(panels.reels, 1800, 3),
      wave(panels.profile, 40, 1),
      wave(panels.follows, 6, 5, 5),
      wave(panels.youtube, 90, 2),
      wave(panels.tokens, 180_000_000, 4),
    ],
  };
}

/**
 * The monitoring screen's data: the warehouse is only read, and nothing is collected here. A missing or
 * outdated warehouse is an answer (`issue`), not an error, so the screen can say what to run.
 */
export function readMonitoring(
  profileRoot: string,
  input: { days?: unknown; demo?: boolean; dbPath?: string; now?: number } = {},
): Monitoring {
  const days = dayRange(kstDay(input.now ?? Date.now()), monitoringRange(input.days));
  if (input.demo) return example(days);
  const file = input.dbPath ?? resolveDbPath(profileRoot, undefined, {}, profileRoot);
  if (!existsSync(file))
    return { builtAt: null, series: [], issue: "분석 창고가 아직 없어요. reels warehouse sync를 먼저 실행해주세요." };
  let db: DB | undefined;
  try {
    db = readOnly(file, true);
    return { builtAt: statSync(file).mtime.toISOString(), series: read(db, days) };
  } catch {
    return { builtAt: null, series: [], issue: "분석 창고를 읽지 못했어요. reels warehouse sync 뒤에 다시 확인해주세요." };
  } finally {
    db?.close();
  }
}
