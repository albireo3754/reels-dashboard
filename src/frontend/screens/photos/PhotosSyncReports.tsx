import { useEffect, useState } from "react";
import type { DashboardBridge } from "../../../middleware/ipc/contract";
import { photosSyncSummary, type PhotosSyncReport, type PhotosSyncView } from "../../../domain/photos/photos-sync";
import { readableTime } from "../../../shared/lib/readable-time";

const reasons: Record<string, string> = {
  "catalog-unreadable": "제외 목록을 읽지 못해 복사하지 않았어요. 저장된 촬영 날짜의 안내를 확인해주세요.",
};

function ReportDetail({ report }: { report: PhotosSyncReport }) {
  const { skipped } = report;
  const passed = skipped
    ? [
        ["이미 있음", skipped.known],
        ["스크린샷", skipped.screenshots],
        ["제외", skipped.excluded],
        ["사본 없음", skipped.missingCopy],
      ].filter(([, n]) => n)
    : [];
  return (
    <>
      {report.status === "permission-required" && (
        <p className="inline-warning">Photos 접근을 허용하면 다음 실행부터 복사해요. 아직 확인하지 못한 날은 그때 이어서 봐요.</p>
      )}
      {report.permission === "limited" && (
        <p className="inline-warning">일부 사진만 허용되어 있어요. 허용하지 않은 사진은 이 결과에 없어요.</p>
      )}
      {report.reason && reasons[report.reason] && <p className="inline-warning">{reasons[report.reason]}</p>}
      {!!report.ranges?.length && (
        <p className="ui-meta">
          촬영일 {report.ranges.map(({ from, to }) => (from === to ? from : `${from} ~ ${to}`)).join(", ")}
          {passed.length > 0 && ` · 건너뜀: ${passed.map(([name, n]) => `${name} ${n}`).join(", ")}`}
        </p>
      )}
      {!!report.unreadDates?.length && <p className="inline-warning">읽지 못한 날: {report.unreadDates.join(", ")}. 다음 실행에서 다시 봐요.</p>}
      {!!report.visits?.length && (
        <ul className="photos-sync-visits">
          {report.visits.map((visit) => (
            <li key={`${visit.localDate}-${visit.start ?? ""}`}>
              {readableTime(visit.start)} · 영상 {visit.videos} · 사진 {visit.photos} · 새로 복사 {visit.copied}
              {visit.failed > 0 && ` · 실패 ${visit.failed}`}
              {visit.remaining > 0 && ` · 남음 ${visit.remaining}`}
              {" · "}
              {visit.cards.length ? `연결된 카드: ${visit.cards.map((c) => c.title).join(", ")}` : "연결된 카드 없음"}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** 매일 자동 동기화 결과. 예약을 켠 적이 없으면 보이지 않는다. */
export function PhotosSyncReports({ bridge }: { bridge: DashboardBridge }) {
  const [view, setView] = useState<PhotosSyncView>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const api = bridge.photosSync;
    if (!api) return;
    let live = true;
    const load = () =>
      api.get({ limit: 7 }).then(
        (next) => {
          if (live) setView(next), setError(false);
        },
        () => live && setError(true),
      );
    void load();
    const stop = api.onChanged?.(() => void load());
    return () => {
      live = false;
      stop?.();
    };
  }, [bridge]);
  if (error) return <p className="inline-warning">Photos 자동 동기화 기록을 읽지 못했어요.</p>;
  if (!view?.reports.length) return null;
  const [latest, ...earlier] = view.reports;
  return (
    <section aria-label="Photos 자동 동기화" className="ui-section">
      <h2>
        자동 동기화 <span>{readableTime(latest.finishedAt ?? latest.startedAt)}</span>
      </h2>
      <p role="status">{photosSyncSummary(latest)}</p>
      <ReportDetail report={latest} />
      {earlier.length > 0 && (
        <details>
          <summary>이전 기록 {earlier.length}건</summary>
          {earlier.map((report) => (
            <div key={report.runId}>
              <p>
                {readableTime(report.startedAt)} · {photosSyncSummary(report)}
              </p>
              <ReportDetail report={report} />
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
