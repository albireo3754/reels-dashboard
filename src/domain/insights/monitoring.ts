/** One number a day, read from the private warehouse, for the monitoring screen's metric panels. */
export const monitoringRanges = [14, 30, 90] as const;
export type MonitoringRange = (typeof monitoringRanges)[number];
export const monitoringRange = (value: unknown): MonitoringRange =>
  monitoringRanges.find((days) => days === value) ?? 30;

/** Null is a day nothing was collected for, which is not a measured zero. */
export type MonitoringPoint = { day: string; value: number | null };
export type MonitoringSeries = {
  id: string;
  label: string;
  /** The channel or system the number belongs to. */
  group: string;
  unit: string;
  /** How the number is made, in one line. */
  note: string;
  points: MonitoringPoint[];
  /** Days of silence that are normal for how often this is collected; unset means daily collection. */
  lateAfterDays?: number;
  /** The items the numbers come from, largest first, for a panel whose graph can show one of them. */
  parts?: MonitoringPart[];
};
export type MonitoringPart = { key: string; label: string; points: MonitoringPoint[] };
export interface Monitoring {
  /** When the warehouse file was last rebuilt. Null when there is none. */
  builtAt: string | null;
  series: MonitoringSeries[];
  /** Why there is nothing, or that the data is an example. */
  issue?: string;
}
export type MonitoringBridge = { read(input?: { days?: number }): Promise<Monitoring> };

const DAY = 86_400_000;
/** `days` calendar days ending on `end` (YYYY-MM-DD), oldest first. */
export function dayRange(end: string, days: number): string[] {
  const last = Date.parse(`${end}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => new Date(last - (days - 1 - i) * DAY).toISOString().slice(0, 10));
}
/** The calendar day in Korea of an instant. */
export const kstDay = (at: number | string) =>
  new Date((typeof at === "string" ? Date.parse(at) : at) + 9 * 3_600_000).toISOString().slice(0, 10);

export type DayValue = { day: string; value: number };
/** Values already counted per day: the days in between stay empty. */
export function dailyValues(rows: DayValue[], days: string[]): MonitoringPoint[] {
  const byDay = new Map<string, number>();
  for (const row of rows) byDay.set(row.day, (byDay.get(row.day) ?? 0) + row.value);
  return days.map((day) => ({ day, value: byDay.get(day) ?? null }));
}

export type PartValue = DayValue & { key: string; label: string };
/** One line per item that gained anything in the range, largest total first. */
export function dailyParts(rows: PartValue[], days: string[]): MonitoringPart[] {
  const items = new Map<string, PartValue[]>();
  for (const row of rows) items.set(row.key, [...(items.get(row.key) ?? []), row]);
  return [...items]
    .map(([key, values]) => ({ key, label: values[0].label, points: dailyValues(values, days) }))
    .map((part) => ({ part, total: summarizeSeries(part.points).total }))
    .filter(({ total }) => total > 0)
    .sort((a, b) => b.total - a.total || a.part.key.localeCompare(b.part.key))
    .map(({ part }) => part);
}

export type LifetimeObservation = { key: string; day: string; value: number; publishedDay?: string | null };
/**
 * Lifetime counters of many items, turned into what was gained each day. An item's first reading counts
 * only when it was published that day or the day before: an older item seen for the first time would
 * otherwise drop its whole history on one day. A counter that went down gains nothing. A day counts only
 * when the day before was read too: after a gap the difference is several days' growth, not one day's.
 */
export function dailyGains(observations: LifetimeObservation[], days: string[]): MonitoringPoint[] {
  const items = new Map<string, LifetimeObservation[]>();
  for (const o of observations) items.set(o.key, [...(items.get(o.key) ?? []), o]);
  const gained = new Map<string, number>();
  const read = new Set(observations.map((o) => o.day));
  for (const readings of items.values()) {
    const byDay = new Map<string, LifetimeObservation>();
    for (const o of readings) if (!byDay.has(o.day) || byDay.get(o.day)!.value < o.value) byDay.set(o.day, o);
    let previous: number | undefined;
    for (const o of [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))) {
      const fresh =
        previous === undefined && !!o.publishedDay && o.publishedDay <= o.day && dayRange(o.day, 2).includes(o.publishedDay);
      const gain = previous === undefined ? (fresh ? o.value : 0) : Math.max(0, o.value - previous);
      gained.set(o.day, (gained.get(o.day) ?? 0) + gain);
      previous = Math.max(previous ?? 0, o.value);
    }
  }
  return days.map((day) => ({ day, value: read.has(dayRange(day, 2)[0]) ? (gained.get(day) ?? null) : null }));
}

export type MonitoringSummary = { total: number; average: number | null; latest: MonitoringPoint | null; measured: number };
export function summarizeSeries(points: MonitoringPoint[]): MonitoringSummary {
  const measured = points.filter((p): p is { day: string; value: number } => p.value !== null);
  const total = measured.reduce((sum, p) => sum + p.value, 0);
  return {
    total,
    average: measured.length ? total / measured.length : null,
    latest: measured.at(-1) ?? null,
    measured: measured.length,
  };
}

/**
 * The last seven days' daily average beside the seven before. Null when either week has fewer than four
 * measured days: two or three days say more about which days were read than about the trend.
 */
export function weekOverWeek(points: MonitoringPoint[]): { recent: number; before: number } | null {
  const average = (week: MonitoringPoint[]) => {
    const { average, measured } = summarizeSeries(week);
    return measured >= 4 ? average : null;
  };
  const recent = average(points.slice(-7)), before = average(points.slice(-14, -7));
  return recent === null || before === null ? null : { recent, before };
}

/** Whole days between the last measured day and the end of the range; null when nothing was measured. */
export function daysBehind(points: MonitoringPoint[]): number | null {
  const last = summarizeSeries(points).latest;
  return last && points.length - 1 - points.indexOf(last);
}

/** Round axis values that cover lo..hi, zero included. */
export function axisTicks(lo: number, hi: number, count = 4): number[] {
  const min = Math.min(0, lo), max = Math.max(0, hi);
  if (min === max) return [0, 1];
  const raw = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let v = Math.floor(min / step) * step; v < max + step; v += step) ticks.push(Number(v.toPrecision(12)));
  return ticks;
}
