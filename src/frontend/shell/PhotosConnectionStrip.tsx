import { permissionLabels } from "../screens/pages";
import { Icon } from "../ui/elements";
import { Dot } from "../ui/primitives";
import type { PhotosConnection } from "./use-photos-connection";

export function PhotosConnectionStrip({ connection, busy }: { connection: PhotosConnection; busy: boolean }) {
  const { status, allowed, protocolOK, refresh, authorize } = connection;
  return (
    <div className="connection-strip">
      <Dot tone={allowed ? "primary" : "warning"} />
      <strong>
        {status ? `Photos ${permissionLabels[status.permission] || status.permission}` : "네이티브 연결 확인 필요"}
      </strong>
      <span className="ui-meta ui-truncate">
        {status
          ? `도우미 ${status.appVersion} · 프로토콜 ${status.protocolVersion}`
          : "앱과 함께 포함된 Photos 도우미에 연결해요."}
      </span>
      <span className="ui-spacer" aria-hidden="true" />
      <button className="small" onClick={refresh} disabled={busy}>
        상태 새로고침
      </button>
      {status && !allowed && (
        <button className="small secondary" onClick={authorize} disabled={busy || !protocolOK}>
          Photos 접근 요청
        </button>
      )}
    </div>
  );
}

/** Stands in for the Photos screens in the shared read-only view. */
export function DesktopOnlyNotice() {
  return (
    <div className="desktop-notice">
      <Icon name="library" />
      <div>
        <strong>촬영본 작업은 데스크톱에서 이어가요.</strong>
        <p>Photos 접근과 원본 복사·이동은 데스크톱 앱에서 실행해주세요.</p>
      </div>
    </div>
  );
}
