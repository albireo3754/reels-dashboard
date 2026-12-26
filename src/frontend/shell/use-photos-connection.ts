import { useEffect, useState } from "react";
import type { DashboardBridge } from "../../middleware/ipc/contract";
import type { Status } from "../../domain/photos/native-protocol";
import { errorMessage } from "../../shared/lib/errors";
import type { ShellStatus } from "./use-shell-status";

/** The bundled Photos helper: its version and the access macOS gave it. A shared read-only view never asks. */
export function usePhotosConnection(bridge: DashboardBridge, { run, setError, setNotice }: ShellStatus) {
  const readOnly = bridge.mode === "web";
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    if (readOnly) return;
    let active = true;
    void bridge
      .request<Status>("status")
      .then((s) => {
        if (active) setStatus(s);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [bridge, readOnly, setError]);
  const protocolOK = !status || status.protocolVersion === 1;
  const allowed = !!status && ["authorized", "limited"].includes(status.permission);
  return {
    status,
    protocolOK,
    allowed,
    canIndex: !readOnly && protocolOK && allowed,
    refresh: () =>
      run("연결 확인", async () => {
        setStatus(await bridge.request<Status>("status"));
        setNotice("연결 상태를 확인했어요.");
      }),
    authorize: () =>
      run("Photos 권한 요청", async () => {
        const { permission } = await bridge.request<{ permission: string }>("authorize");
        setStatus((prev) => ({
          ...prev,
          appVersion: prev?.appVersion || "",
          protocolVersion: prev?.protocolVersion || 1,
          permission,
        }));
      }),
  };
}
export type PhotosConnection = ReturnType<typeof usePhotosConnection>;
