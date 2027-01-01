import { useState, useEffect } from "react";
import {
  latestFailure,
  recommendationText,
  type OperationsBridge,
  type Operations,
  type Health,
  type Routine,
  type Tick,
} from "../../../domain/scheduler/operations";
import "./operations.css";

const colors = [
  "#62c7a1",
  "#91b9ed",
  "#f1ba6d",
  "#a3a0ed",
  "#f09470",
  "#b2b1c8",
];
const tops = [
  "M7 1h2v3H7z",
  "M3 1h2v3H3zM11 1h2v3h-2z",
  "M5 2h6v2H5z",
  "M4 1h2v2H4zM10 1h2v2h-2zM6 3h4v1H6z",
  "M2 2h3v2H2zM11 2h3v2h-3z",
  "M6 1h4v1H6zM5 2h6v2H5z",
];
function Robot({ i }: { i: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 18"
      width="36"
      height="40"
      shapeRendering="crispEdges"
    >
      <g fill="#253f3c">
        <path d={tops[i]} />
        <path d="M3 4h10v1h2v7h-2v1h-1v3h-2v1H9v-2H7v2H6v-1H4v-3H3v-1H1V5h2z" />
      </g>
      <path fill={colors[i]} d="M3 5h10v1h1v5h-1v1H3v-1H2V6h1zM5 13h6v2H5z" />
      <path fill="white" d="M4 7h8v4H4z" />
      <path fill="#253f3c" d="M5 8h2v2H5zM9 8h2v2H9z" />
    </svg>
  );
}
function clock(ms: number) {
  return ms
    ? new Date(ms).toLocaleString("ko-KR", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: "Asia/Seoul",
      })
    : "미정";
}
const glyph: Record<Health, string> = {
  정상: "",
  실행중: "▶",
  대기: "·",
  확인: "!",
  누락: "?",
  실패: "×",
  건너뜀: "–",
  미확인: "?",
  지연: "!",
};
const reasonOf = (t: Tick) => t.reason || "원인이 기록되지 않았어요";
function LastFailure({ r }: { r: Routine }) {
  const t = latestFailure(r);
  return t ? (
    <span className="ops-failure" title={reasonOf(t)}>
      <b>
        {clock(t.at)} 실패{r.count > 1 ? " " + r.count + "회 연속" : ""}
      </b>{" "}
      · {reasonOf(t)}
    </span>
  ) : null;
}
function Runs({ r }: { r: Routine }) {
  const failures = r.history.filter((t) => t.state === "실패");
  const others = r.history.filter((t) => t.state !== "실패");
  return (
    <>
      {!!failures.length && (
        <>
          <b>실패 기록 {failures.length}건</b>
          <ul className="ops-failures">
            {failures.map((t, i) => (
              <li key={i}>
                <b>{clock(t.at)}</b> {reasonOf(t)}
              </li>
            ))}
          </ul>
        </>
      )}
      {others.map((t, i) => (
        <span key={i}>
          {clock(t.at)} {t.state}
        </span>
      ))}
    </>
  );
}
function History({ r }: { r: Routine }) {
  return (
    <span
      className="ops-history"
      aria-label={"최근 실행 " + r.history.length + "회"}
    >
      {Array.from({ length: 12 }, (_, i) => {
        const t = r.history[11 - i];
        return (
          <span
            key={i}
            data-state={t?.state}
            title={
              t
                ? clock(t.at) +
                  " · " +
                  t.state +
                  (t.state === "실패" ? " · " + reasonOf(t) : "")
                : "기록 없음"
            }
          >
            {t ? glyph[t.state] : ""}
          </span>
        );
      })}
    </span>
  );
}
function Advice({ r }: { r: Routine }) {
  const [copy, setCopy] = useState("");
  return (
    <div className="ops-advice">
      <b>{r.name}</b> · {r.count > 1 ? r.count + "회 연속 실패" : r.state}
      <p>{r.advice}</p>
      <button
        className="secondary small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(recommendationText(r));
            setCopy("복사됨");
          } catch {
            setCopy("복사 실패");
          }
        }}
      >
        {copy || "수정 요청문 복사"}
      </button>
    </div>
  );
}
export function OperationsPanel({ api }: { api: OperationsBridge }) {
  const [d, set] = useState<Operations>(),
    [error, fail] = useState(false),
    [expanded, expand] = useState(true),
    [all, more] = useState(false),
    [source, select] = useState(""),
    [picked, pick] = useState("");
  useEffect(() => {
    let gone = false,
      busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const value = await api.read();
        if (!gone) {
          set(value);
          fail(false);
        }
      } catch {
        if (!gone) fail(true);
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 30000);
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      gone = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [api]);
  const advice = d?.routines.filter((r) => r.advice) ?? [];
  const active = d?.sources.find((a) => a.name === source);
  return (
    <section className="ops" aria-label="운영 관제" data-testid="operations">
      <div className="ops-top">
        <h2>운영 관제</h2>
        {d && (
          <span className="ops-pill">
            추천 {advice.length} · 응답 대기{" "}
            {d.issues.includes("접수함 조회 실패") ? "—" : d.requests.length}
          </span>
        )}
        <span className="ops-stamp">
          {error
            ? "갱신 실패 · 이전 기록"
            : d
              ? clock(d.at) + " 기준 · 30초 간격"
              : "불러오는 중"}
        </span>
        <button
          className="small"
          onClick={() => expand(!expanded)}
          aria-expanded={expanded}
        >
          {expanded ? "접기" : "펼치기"}
        </button>
      </div>
      {d && expanded && (
        <>
          {!!d.issues.length && (
            <p className="ops-warning">{d.issues.join(" · ")}</p>
          )}
          <div className="ops-roster">
            {d.sources.map((a, i) => (
              <button
                key={a.name}
                onClick={() => select(source === a.name ? "" : a.name)}
                aria-pressed={a.name === source}
              >
                <Robot i={i} />
                <span>
                  <b>{a.name}</b>
                  <small>{a.status}</small>
                </span>
              </button>
            ))}
          </div>
          {active && (
            <div className="ops-source">
              <b>
                {active.name} · {active.status}
              </b>
              　출처별 기록은 같은 작업을 포함할 수 있어요.
              {active.items.map((s, i) => (
                <div key={i}>{s}</div>
              ))}
            </div>
          )}
          <div className="ops-grid">
            <div>
              <div className="ops-top">
                <h3>루틴 상태 · {d.routines.length}</h3>
                <small>최근 12회 · 오른쪽이 최신</small>
              </div>
              {d.routines.slice(0, all ? undefined : 5).map((r) => {
                const key = r.name + "-" + r.owner;
                return (
                  <div key={key}>
                    <button
                      className="ops-row"
                      aria-expanded={picked === key}
                      onClick={() => pick(picked === key ? "" : key)}
                    >
                      <span className="ops-title">
                        <b title={r.name}>{r.name}</b>
                        <small>{r.owner}</small>
                      </span>
                      <History r={r} />
                      <span className="ops-state" data-state={r.state}>
                        {r.state}
                      </span>
                      <LastFailure r={r} />
                    </button>
                    {picked === key && (
                      <div className="ops-detail">
                        <b>{r.name}</b>
                        <p>
                          다음 예약 {clock(r.next)} · 한국 시간
                          {r.owner.startsWith("launchd") && d.ledgerAt
                            ? " · 장부 갱신 " + clock(d.ledgerAt)
                            : ""}
                        </p>
                        <Runs r={r} />
                      </div>
                    )}
                  </div>
                );
              })}
              {!d.routines.length && <p>확인된 예약이 없어요.</p>}
              <div className="ops-top">
                <small>■ 정상　× 실패　– 건너뜀　? 누락·미확인</small>
                {d.routines.length > 5 && (
                  <button className="small" onClick={() => more(!all)}>
                    {all ? "간단히" : "전체 보기"}
                  </button>
                )}
              </div>
            </div>
            <div className="ops-side">
              <h3>확인할 일</h3>
              {advice.length ? (
                advice.map((r) => (
                  <Advice key={r.owner + r.name + r.history[0]?.at} r={r} />
                ))
              ) : (
                <p className="ops-quiet">
                  {d.routines.length
                    ? "현재 확인한 기록에 추천할 조치가 없어요."
                    : "루틴 정보를 기다리고 있어요."}
                </p>
              )}
              <details>
                <summary>
                  OpenBot 응답 대기 ·{" "}
                  {d.issues.includes("접수함 조회 실패")
                    ? "미확인"
                    : d.requests.length}
                </summary>
                {d.requests.map((s, i) => (
                  <p key={i}>{s}</p>
                ))}
              </details>
              <h3>자원 사용</h3>
              <div className="ops-top">
                <small>Mac CPU · 수집 구간</small>
                <b>{d.cpu == null ? "—" : d.cpu + "%"}</b>
              </div>
              {d.cpu !== null && (
                <progress max="100" value={d.cpu} aria-label="CPU 사용률" />
              )}
              <div className="ops-top">
                <small>디스크 여유</small>
                <b>{d.diskGiB == null ? "—" : d.diskGiB + " GiB"}</b>
              </div>
              <div className="ops-top">
                <small>오늘 OpenBot 추정 비용</small>
                <b>{d.cost == null ? "—" : "$" + d.cost.toFixed(2)}</b>
              </div>
              <small>
                한국 시간 · 미산정 {d.unpriced}건 제외 · 실제 결제액과 다를 수
                있어요.
              </small>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
