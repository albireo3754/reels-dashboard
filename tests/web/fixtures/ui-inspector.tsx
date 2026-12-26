import { createRoot } from "react-dom/client";
import { App } from "../../../src/frontend/shell/App";
import { createDemoBridge } from "../../../src/middleware/ipc/demo/demo";
import type { WorkbenchBridge } from "../../../src/domain/workbench/workbench";
import type { KeyAction } from "../../../src/shared/lib/keymap";
import { ShortcutsProvider } from "../../../src/frontend/ui/shortcuts";
import { UiInspector } from "../../../src/frontend/features/ui-inspector";
import "../../../src/frontend/shell/styles.css";
const bridge = createDemoBridge();
if (new URLSearchParams(location.search).has("enabled")) {
  const listeners = new Set<(action: KeyAction) => void>();
  const state = {
    workspace: "/tmp/synthetic-reels-source",
    sessions: [],
    previewURL: "http://127.0.0.1:4183",
    providers: [
      { id: "codex" as const, label: "Codex" },
      { id: "claude" as const, label: "Claude Code" },
    ],
    defaultProvider: "codex" as const,
    terminalBackend: {
      selected: "direct" as const,
      effective: "direct" as const,
      herdrInstalled: false,
      session: "default",
      forcedByEnv: true,
      checking: false,
    },
  };
  const workbench: WorkbenchBridge = {
    state: async () => state,
    chooseWorkspace: async () => state,
    start: async () => {
      throw new Error("This test must not start a process");
    },
    snapshot: async () => {
      throw new Error("No terminal sessions");
    },
    write: async () => {
      throw new Error("No automatic PTY submission");
    },
    resize: async () => {},
    stop: async () => {},
    remove: async () => {},
    close: async () => {},
    setTerminalBackend: async () => state,
    reattach: async () => {
      throw new Error("No terminal sessions");
    },
    hideWindow: async () => {},
    openPreview: async () => {},
    onEvent: () => () => {},
    onShortcut: (callback) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
  };
  Object.assign(bridge, { workbench });
  document.addEventListener("keydown", (event) => {
    if (event.metaKey && event.shiftKey && event.code === "KeyC") {
      event.preventDefault();
      listeners.forEach((callback) => callback("inspectUi"));
    }
  });
}
const counts = { close: 0, feedback: [] as string[], documentEscape: 0, cancel: 0 };
Object.assign(window, { inspectorCounts: counts });
const inspectorOnly = new URLSearchParams(location.search).has("standalone");
const countCloseAndStayMounted = () => counts.close++;
const countEscapeReachingDocument = (event: KeyboardEvent) => {
  if (event.key === "Escape") counts.documentEscape++;
};
createRoot(document.getElementById("root")!).render(
  <ShortcutsProvider host={bridge.workbench}>
    {inspectorOnly ? (
      <>
        <button type="button">합성 대상</button>
        <UiInspector
          onClose={countCloseAndStayMounted}
          onFeedback={(text) => counts.feedback.push(text)}
        />
      </>
    ) : (
      <App bridge={bridge} />
    )}
  </ShortcutsProvider>,
);
if (inspectorOnly) {
  document.addEventListener("keydown", countEscapeReachingDocument);
  document.addEventListener("cancel", () => counts.cancel++, true);
}
