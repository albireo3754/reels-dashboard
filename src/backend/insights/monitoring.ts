import { existsSync, statSync } from "node:fs";
import {
  dailyGains,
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

function read(db: DB, days: string[]): MonitoringSeries[] {
  const since = days[0];
  const account = all(
    db,
    `SELECT date_kst day, SUM(CASE WHEN profile_views_status='ok' THEN profile_views END) views,
            SUM(CASE WHEN follows_status='ok' THEN net_follows END) follows
     FROM fact_account_daily WHERE platform='instagram' AND is_partial_day=0 AND date_kst>=? GROUP BY 1`,
    since,
  );
  const column = (name: string) =>
    account.filter((r) => r[name] != null).map((r) => ({ day: String(r.day), value: Number(r[name]) }));
  const tokens = all(
    db,
    "SELECT usage_date_kst day, SUM(total_tokens) value FROM fact_ai_sessions WHERE usage_date_kst>=? AND total_tokens IS NOT NULL GROUP BY 1",
    since,
  ).map((r) => ({ day: String(r.day), value: Number(r.value) }));
  return [
    { id: "blog-views", group: "블로그", label: "글 조회수", unit: "회",
      note: "네이버 블로그 글별 일 조회수의 합", points: dailyValues(itemDays(db, "naver_blog", "views", since), days) },
    { id: "reels-views", group: "Instagram", label: "릴스 조회 증가", unit: "회",
      note: "릴스별 누적 조회수가 전날보다 늘어난 양의 합(전날도 수집된 날만)", points: dailyGains(lifetime(db, "instagram", "views"), days) },
    { id: "instagram-profile", group: "Instagram", label: "프로필 조회", unit: "회",
      note: "계정 프로필 조회수(수집이 끝난 날만)", points: dailyValues(column("views"), days) },
    { id: "instagram-follows", group: "Instagram", label: "순 팔로우", unit: "명",
      note: "팔로우에서 언팔로우를 뺀 수", points: dailyValues(column("follows"), days) },
    { id: "youtube-views", group: "YouTube", label: "영상 조회 증가", unit: "회",
      note: "영상별 공개 조회수가 전날보다 늘어난 양의 합(전날도 수집된 날만)", points: dailyGains(lifetime(db, "youtube", "public_view_count"), days) },
    { id: "ai-tokens", group: "AI", label: "토큰 사용량", unit: "토큰",
      note: "Claude·Codex 세션의 총 토큰", points: dailyValues(tokens, days) },
  ];
}

/** A made-up but steady shape, so the demo and background QA never open a real file. */
function example(days: string[]): Monitoring {
  const wave = (scale: number, phase: number) =>
    days.map((day, i) => ({
      day,
      value: i % 11 === 7 ? null : Math.round(scale * (1 + 0.45 * Math.sin((i + phase) / 2.3) + i / (days.length * 2))),
    }));
  return {
    builtAt: null,
    issue: "예시 데이터",
    series: [
      { id: "blog-views", group: "블로그", label: "글 조회수", unit: "회", note: "예시 데이터", points: wave(320, 0) },
      { id: "reels-views", group: "Instagram", label: "릴스 조회 증가", unit: "회", note: "예시 데이터", points: wave(1800, 3) },
      { id: "instagram-follows", group: "Instagram", label: "순 팔로우", unit: "명", note: "예시 데이터",
        points: wave(6, 5).map((p) => ({ ...p, value: p.value === null ? null : p.value - 5 })) },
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
