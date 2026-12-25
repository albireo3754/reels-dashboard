import { useCallback, useEffect, useState } from "react";
import {
  emptyYoutubeState,
  youtubeRows,
  youtubeStatusLabels,
  youtubeWatchInput,
  type YoutubeMetricsBridge,
  type YoutubeMetricsState,
} from "../../../../domain/insights/youtube-metrics";
import { errorMessage } from "../../../../shared/lib/errors";
import "./youtube-metrics.css";

const stamp = (s: string) =>
  new Date(s).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const number = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("ko-KR"));
const length = (n: number | null | undefined) =>
  n == null ? "—" : `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
/** "EP05" or "EP02=videoId", one per line. */
const watchText = (state: YoutubeMetricsState) =>
  state.watch.map((w) => (w.videoId ? `${w.label}=${w.videoId}` : w.label)).join("\n");
const parseWatch = (text: string) =>
  youtubeWatchInput.parse(
    text.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
      const [label, id] = line.split("=").map((part) => part.trim());
      return { label, videoId: id || null };
    }),
  );

export function YoutubeMetrics({ api }: { api?: YoutubeMetricsBridge }) {
  const [state, setState] = useState<YoutubeMetricsState>(emptyYoutubeState);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async (work: () => Promise<YoutubeMetricsState | null>) => {
    setBusy(true);
    setError("");
    try {
      const next = await work();
      if (next) {
        setState(next);
        setDraft(watchText(next));
        setError(next.lastError ?? "");
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    if (api) void run(() => api.get());
  }, [api, run]);
  if (!api) return null;
  const rows = youtubeRows(state);
  return (
    <section className="youtube-metrics" aria-label="YouTube 영상 지표">
      <header>
        <h2>YouTube 영상 지표</h2>
        <p>
          {state.connection ? `${state.connection.channelTitle} · ` : "연결 전 · "}
          {state.snapshot ? `조회 시점 ${stamp(state.snapshot.collectedAt)} (KST)` : "수집 기록 없음"}
        </p>
        <button className="small secondary" disabled={busy} onClick={() => void run(() => api.connect())}>
          조회용 인증 파일 연결
        </button>
        <button className="small" disabled={busy || !state.connection} onClick={() => void run(() => api.refresh())}>
          YouTube에서 가져오기
        </button>
      </header>
      {state.history.length > 1 && (
        <label>
          수집 기록
          <select
            value={state.snapshot?.id ?? ""}
            onChange={(e) => void run(() => api.get({ snapshotId: e.target.value }))}
          >
            {state.history.map((h) => <option key={h.id} value={h.id}>{stamp(h.collectedAt)}</option>)}
          </select>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>회차</th><th>제목</th><th>상태</th><th>공개일</th><th>길이</th><th>조회</th><th>좋아요</th><th>댓글</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label ?? row.videoId}>
              <td>{row.label ?? "—"}</td>
              <td>
                {row.video && row.status === "public" ? (
                  <a href={`https://www.youtube.com/watch?v=${row.videoId}`} target="_blank" rel="noreferrer">{row.video.title}</a>
                ) : (
                  (row.video?.title ?? "—")
                )}
              </td>
              <td>{youtubeStatusLabels[row.status]}</td>
              <td>{row.video?.publishedAt ? stamp(row.video.publishedAt) : "—"}</td>
              <td>{length(row.video?.durationSeconds)}</td>
              <td>{number(row.video?.viewCount)}</td>
              <td>{number(row.video?.likeCount)}</td>
              <td>{number(row.video?.commentCount)}</td>
            </tr>
          ))}
          {!rows.length && <tr><td colSpan={8}>표시할 영상이 없어요.</td></tr>}
        </tbody>
      </table>
      <p>조회·좋아요·댓글은 조회 시점의 누적값이에요. 유지율·30초 시청 지속은 YouTube Analytics 권한 확인 전이라 수집하지 않아요.</p>
      <label>
        <span>지켜볼 회차 (한 줄에 하나: <code>EP05</code> 또는 <code>EP02=영상ID</code>)</span>
        <textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} />
      </label>
      <button className="small secondary" disabled={busy} onClick={() => void run(async () => api.setWatch(parseWatch(draft)))}>
        회차 목록 저장
      </button>
    </section>
  );
}
