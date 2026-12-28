import { useEffect, useState } from "react";
import type { DashboardBridge } from "../../middleware/ipc/contract";
import { useApiCredits } from "../features/api-credit";
import { useWorkspaceNavigation } from "../features/workspace-shell";
import type { Tab } from "../screens/pages";
import { photoExportActions, usePhotoExport } from "../screens/photos/usePhotoExport";
import { useBoardView } from "./use-board-view";
import { useDashboard } from "./use-dashboard";
import { usePhotosConnection } from "./use-photos-connection";
import { useScreenRequests } from "./use-screen-requests";
import { useShellStatus } from "./use-shell-status";
import { useTerminalDrawer } from "./use-terminal-drawer";

/**
 * Everything that outlives a single screen. Screens unmount when the tab changes (except the kept ones in
 * tabs.tsx), so state that must survive a visit elsewhere is held here and handed down.
 */
export function useShell(bridge: DashboardBridge) {
  const navigation = useWorkspaceNavigation<Tab>("dashboard");
  const { current: tab, navigate: setTab } = navigation;
  const readOnly = bridge.mode === "web";
  const terminal = useTerminalDrawer(bridge.workbench);
  const status = useShellStatus();
  const requests = useScreenRequests(bridge, setTab, status.run);
  const dashboard = useDashboard({ bridge, visible: tab === "dashboard", status });
  const board = useBoardView(bridge.mode, dashboard.value.projects);
  const [planningRevision, setPlanningRevision] = useState(0);
  const photosConnection = usePhotosConnection(bridge, status);
  const [editorRendering, setEditorRendering] = useState(false);
  const photo = usePhotoExport();
  const photoActions = photoExportActions(photo, {
    bridge,
    run: status.run,
    setTab,
    setNotice: status.setNotice,
    setEditorProject: requests.setEditorProject,
    refreshDashboard: dashboard.refresh,
    editorRendering,
  });
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");
  const { clearApiKeyRequest } = requests;
  useEffect(() => {
    if (tab === "settings") return;
    setToken("");
    // Left before the keys were read: the request must not take the focus on a later visit.
    clearApiKeyRequest();
  }, [tab, clearApiKeyRequest]);
  const apiCredits = useApiCredits(bridge.mode === "desktop" ? bridge.apiCredits : undefined);
  return {
    bridge,
    readOnly,
    navigation,
    tab,
    setTab,
    /** A visit from the menu: the cards are read again and old messages are cleared. */
    visit: (target: Tab) => {
      setTab(target);
      if (target === "dashboard") dashboard.refresh();
      status.setError("");
      status.setNotice("");
    },
    terminal,
    status,
    requests,
    dashboard,
    board,
    planning: { revision: planningRevision, saved: () => setPlanningRevision((n) => n + 1) },
    photosConnection,
    photo,
    photoActions,
    editorRendering,
    setEditorRendering,
    sync: { endpoint, setEndpoint, token, setToken },
    apiCredits,
  };
}
export type Shell = ReturnType<typeof useShell>;
