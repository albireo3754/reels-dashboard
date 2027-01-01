import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  axisTicks,
  daysBehind,
  monitoringRanges,
  summarizeSeries,
  weekOverWeek,
  type Monitoring,
  type MonitoringBridge,
  type MonitoringPoint,
  type MonitoringRange,
  type MonitoringSeries,
} from "../../../domain/insights/monitoring";
import { errorMessage } from "../../../shared/lib/errors";
import "./monitoring.css";

const full = (n: number) => Math.round(n).toLocaleString("ko-KR");
const compact = new Intl.NumberFormat("ko-KR", { notation: "compact", maximumFractionDigits: 1 });
const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
const longDay = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short", timeZone: "UTC" });
const stamp = (iso: string) =>
  new Date(iso).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

const height = 148;
const pad = { left: 46, right: 12, top: 10, bottom: 24 };
/** Instagram closes a day's follows a day or two late, so only a longer silence is worth a word. */
const lateAfterDaily = 3;

/** One series over time: a 2px line broken where a day was not collected, with a crosshair that reads one day. */
function Graph({ series }: { series: MonitoringSeries }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(180, Math.round(entry.contentRect.width))));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => setAt(null), [series.id, series.points.length]);

  const { points } = series;
  const values = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const ticks = axisTicks(Math.min(0, ...values), Math.max(1, ...values));
  const lo = ticks[0], hi = ticks.at(-1)!;
  const plotW = width - pad.left - pad.right, plotH = height - pad.top - pad.bottom;
  const x = (i: number) => pad.left + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2);
  const y = (v: number) => pad.top + (1 - (v - lo) / (hi - lo)) * plotH;

  // Consecutive measured days make one stroke; a measured day between two gaps is a dot.
  const strokes: string[] = [];
  const alone: number[] = [];
  let run: number[] = [];
  const flush = () => {
    if (run.length === 1) alone.push(run[0]);
    else if (run.length) strokes.push(run.map((i, n) => `${n ? "L" : "M"}${x(i).toFixed(1)} ${y(points[i].value!).toFixed(1)}`).join(" "));
    run = [];
  };
  points.forEach((p, i) => (p.value === null ? flush() : run.push(i)));
  flush();

  const every = Math.max(1, Math.ceil(points.length / Math.max(2, Math.floor(plotW / 64))));
  const labelled = points.map((_, i) => i).filter((i) => (points.length - 1 - i) % every === 0);
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - box.left - pad.left) / plotW;
    setAt(Math.min(points.length - 1, Math.max(0, Math.round(ratio * (points.length - 1)))));
  };
  const key = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    event.preventDefault();
    setAt((now) => Math.min(points.length - 1, Math.max(0, (now ?? points.length - 1) + (now === null ? 0 : step))));
  };
  const shown = at === null ? null : points[at];
  return (
    <div className="mon-graph" ref={frame}>
      <svg
        width={width}
        height={height}
        role="img"
        tabIndex={0}
        aria-label={`${series.group} ${series.label} 일별 추이. 좌우 화살표로 날짜를 옮겨요.`}
        onPointerMove={move}
        onPointerLeave={() => setAt(null)}
        onKeyDown={key}
        onBlur={() => setAt(null)}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line className={tick === 0 ? "mon-zero" : "mon-grid"} x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} />
            <text className="mon-axis" x={pad.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {compact.format(tick)}
            </text>
          </g>
        ))}
        {labelled.map((i) => (
          <text key={i} className="mon-axis" x={x(i)} y={height - 8} textAnchor="middle">
            {shortDay(points[i].day)}
          </text>
        ))}
        {shown && <line className="mon-cross" x1={x(at!)} x2={x(at!)} y1={pad.top} y2={pad.top + plotH} />}
        {strokes.map((d) => (
          <path key={d} className="mon-line" d={d} />
        ))}
        {alone.map((i) => (
          <circle key={i} className="mon-dot" cx={x(i)} cy={y(points[i].value!)} r={3} />
        ))}
        {shown && shown.value !== null && <circle className="mon-focus" cx={x(at!)} cy={y(shown.value)} r={5} />}
      </svg>
      {shown && (
        <div
          className="mon-tip"
          role="status"
          style={{ left: Math.min(width - 150, Math.max(0, x(at!) - 70)) }}
        >
          <span>{longDay(shown.day)}</span>
          <strong>{shown.value === null ? "수집 없음" : `${full(shown.value)}${series.unit}`}</strong>
        </div>
      )}
    </div>
  );
}

/** The items behind a panel's numbers; picking one draws only that item above, picking it again brings all back. */
function Parts({ series, picked, pick }: { series: MonitoringSeries; picked: string | null; pick: (key: string | null) => void }) {
  const rows = (series.parts ?? []).map((part) => ({ ...part, total: summarizeSeries(part.points).total }));
  if (!rows.length) return null;
  return (
    <details className="mon-table">
      <summary>글별로 보기</summary>
      <ul className="mon-parts">
        {rows.map((row) => (
          <li key={row.key}>
            <button aria-pressed={picked === row.key} title={row.label} onClick={() => pick(picked === row.key ? null : row.key)}>
              <span>{row.label}</span>
              <i style={{ width: `${(row.total / rows[0].total) * 100}%` }} />
              <b>
                {full(row.total)}
                {series.unit}
              </b>
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Table({ series }: { series: MonitoringSeries }) {
  return (
    <details className="mon-table">
      <summary>표로 보기</summary>
      <p className="mon-note">{series.note}</p>
      <table>
        <thead>
          <tr>
            <th scope="col">날짜</th>
            <th scope="col">
              {series.label} ({series.unit})
            </th>
          </tr>
        </thead>
        <tbody>
          {[...series.points].reverse().map((p: MonitoringPoint) => (
            <tr key={p.day}>
              <th scope="row">{longDay(p.day)}</th>
              <td>{p.value === null ? "수집 없음" : full(p.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/** One small line beside the graph; the exact number stays in the tooltip when it is shortened. */
function Stat({ label, value, unit = "", title }: { label: string; value: string; unit?: string; title?: string }) {
  return (
    <div title={title}>
      <dt>{label}</dt>
      <dd>
        {value}
        {unit && <small>{unit}</small>}
      </dd>
    </div>
  );
}

/** Seven days against the seven before: a share when the numbers can only grow, otherwise the plain difference. */
function weekChange(series: MonitoringSeries): string | null {
  const weeks = weekOverWeek(series.points);
  if (!weeks) return null;
  const { recent, before } = weeks;
  const signed = before <= 0 || series.points.some((p) => (p.value ?? 0) < 0);
  const change = signed ? recent - before : ((recent - before) / before) * 100;
  const size = Math.abs(change).toLocaleString("ko-KR", { maximumFractionDigits: signed ? 1 : 0 });
  return `${size === "0" ? "" : change > 0 ? "▲ " : "▼ "}${size}${signed ? series.unit : "%"}`;
}

function MetricPanel({ series: whole }: { series: MonitoringSeries }) {
  const [picked, setPicked] = useState<string | null>(null);
  const part = whole.parts?.find((p) => p.key === picked);
  const series = useMemo(() => (part ? { ...whole, points: part.points } : whole), [whole, part]);
  const summary = useMemo(() => summarizeSeries(series.points), [series]);
  const late = daysBehind(series.points) ?? 0;
  const change = weekChange(series);
  const number = (label: string, value: number | null) => (
    <Stat
      label={label}
      value={value === null ? "—" : Math.abs(value) >= 1_000_000 ? compact.format(value) : full(value)}
      unit={value === null || series.unit === "토큰" ? "" : series.unit}
      title={value === null ? undefined : `${full(value)}${series.unit}`}
    />
  );
  return (
    <details className="mon-panel" open>
      <summary>
        <span>{series.group}</span> {series.label}
        {part && <em className="mon-late">{part.label}</em>}
        {late >= (whole.lateAfterDays ?? lateAfterDaily) && <em className="mon-late">{late}일째 수집 없음</em>}
      </summary>
      {summary.measured ? (
        <div className="mon-body">
          <Graph series={series} />
          <dl className="mon-stats">
            {number(`최근 ${shortDay(summary.latest!.day)}`, summary.latest!.value)}
            {number(`${series.points.length}일 합계`, summary.total)}
            {number("일 평균", summary.average)}
            <Stat label="7일 변화" value={change ?? "—"} title="최근 7일과 그 전 7일의 하루 평균 비교. 각각 4일 이상 수집됐을 때만 보여요." />
            <Stat label="수집" value={String(summary.measured)} unit={`/ ${series.points.length}일`} />
          </dl>
        </div>
      ) : (
        <p className="mon-empty">이 기간에 수집된 값이 없어요.</p>
      )}
      <Parts series={whole} picked={part?.key ?? null} pick={setPicked} />
      <Table series={series} />
    </details>
  );
}

export function MonitoringScreen({ api }: { api: MonitoringBridge }) {
  const [days, setDays] = useState<MonitoringRange>(30);
  const [data, setData] = useState<Monitoring | null>(null);
  const [error, setError] = useState("");
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    api
      .read({ days })
      .then((next) => current && setData(next))
      .catch((e) => current && setError(errorMessage(e)));
    return () => {
      current = false;
    };
  }, [api, days, turn]);
  useEffect(() => {
    const shown = () => !document.hidden && setTurn((n) => n + 1);
    document.addEventListener("visibilitychange", shown);
    return () => document.removeEventListener("visibilitychange", shown);
  }, []);

  return (
    <section className="mon" data-testid="monitoring" aria-label="모니터링">
      <header className="mon-top">
        <div className="ui-segmented" role="group" aria-label="기간">
          {monitoringRanges.map((range) => (
            <button key={range} aria-pressed={days === range} onClick={() => setDays(range)}>
              {range}일
            </button>
          ))}
        </div>
        {data?.issue && data.series.length > 0 && <span className="mon-pill">{data.issue}</span>}
        <span className="mon-stamp" title="선이 끊긴 날은 수집되지 않은 날이에요.">{data?.builtAt ? `창고 갱신 ${stamp(data.builtAt)}` : ""}</span>
        <button className="secondary" onClick={() => setTurn((n) => n + 1)}>
          새로고침
        </button>
      </header>
      {error && <p className="mon-empty" role="alert">{error}</p>}
      {!error && data && !data.series.length && <p className="mon-empty">{data.issue ?? "표시할 지표가 없어요."}</p>}
      {data && data.series.length > 0 && (
        <div className="mon-panels">
          {data.series.map((series) => <MetricPanel key={series.id} series={series} />)}
        </div>
      )}
    </section>
  );
}
