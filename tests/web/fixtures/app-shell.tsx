import { createRoot } from "react-dom/client";
import "../../../src/frontend/ui/tokens.css";
import "../../../src/frontend/ui/components.css";
import { App } from "../../../src/frontend/shell/App";
import { ShortcutsProvider } from "../../../src/frontend/ui/shortcuts";
import "../../../src/frontend/shell/styles.css";
import type { DashboardBridge } from "../../../src/middleware/ipc/contract";
import { createDemoBridge } from "../../../src/middleware/ipc/demo/demo";
import type { Dashboard } from "../../../src/domain/content/project";
import type { EditorProject } from "../../../src/domain/editing/editor";

/**
 * The app shell over the synthetic demo bridge, with `?mode=` choosing which bridge it looks like. `desktop`
 * adds the parts only the packaged app has. Every call the shell makes itself is recorded in order.
 */
const mode = (new URLSearchParams(location.search).get("mode") ?? "demo") as DashboardBridge["mode"];
const calls: string[] = [];
const dashboardListeners = new Set<(value: Dashboard) => void>();
const openedListeners = new Set<(project: EditorProject) => void>();
const subscribe = <T,>(listeners: Set<(value: T) => void>) => (callback: (value: T) => void) => {
  listeners.add(callback);
  return () => void listeners.delete(callback);
};
const demo = createDemoBridge();
const none = () => () => {};
const terminal = { id: "session-1", kind: "codex", phase: "implement", title: "Codex", status: "running", startedAt: "2026-11-16T00:00:00.000Z" };
const workbenchState = {
  workspace: "/tmp/synthetic-reels-source", sessions: [], previewURL: "http://127.0.0.1:4183",
  providers: [{ id: "codex", label: "Codex" }], defaultProvider: "codex",
  terminalBackend: { selected: "direct", effective: "direct", herdrInstalled: false, session: "default", forcedByEnv: true, checking: false },
};
const desktopOnly = {
  callShorts: { status: async () => ({ notes: "connected", inbox: "/demo/inbox", inboxCount: 0, recent: [] }) },
  meetingNotes: { transcribe: async () => null, summarize: async () => { throw new Error("UNSUPPORTED"); } },
  apiCredits: { list: async () => [], record: async () => [] },
  executionLogs: { list: async () => [] },
  muse: { paired: async () => false, send: async () => { throw new Error("UNSUPPORTED"); }, stop: async () => {} },
  mobileBriefing: {
    status: async () => {
      calls.push("mobileBriefing.status");
      return { state: "connected", siteUrl: null, checkedAt: null, syncedAt: null, contentCount: null, assetCount: null };
    },
    open: async () => {},
  },
  projects: {
    merge: async () => { throw new Error("UNSUPPORTED"); },
    linkEdit: async () => { throw new Error("UNSUPPORTED"); },
    listEdits: async () => (await demo.editor.list()).map(({ id }) => ({ kind: "video", id, title: "합성", ownerId: "a" })),
    progress: async () => {
      calls.push("projects.progress");
      return {
        finishedBlogs: [],
        progress: [{
          projectId: "demo-project-2", runId: "run-1", runTitle: "커피", channel: "blog", definition: "blog", definitionTitle: "블로그",
          status: "waiting", stepId: "recall", stepTitle: "기억 메모", waitingOn: "user", updatedAt: "2026-11-16T00:00:00.000Z", openRuns: 1, summary: "기억 메모 대기",
        }],
      };
    },
  },
  blog: {
    canonicalProjects: async () => {
      calls.push("blog.canonicalProjects");
      return [
        { id: "demo-project-1", title: "도쿄의 오후 산책", published: false },
        { id: "demo-project-2", title: "골목에서 찾은 커피", published: false, manuscript: false },
      ];
    },
    openCanonical: async (projectId: string) => {
      calls.push(`blog.openCanonical ${projectId}`);
      return { projectId, title: "합성 원고", url: "about:blank" };
    },
    onResultsChanged: none, onExtractProgress: none, results: async () => [], extractDirectory: async () => null,
  },
  agent: {
    reportContext: async () => {}, onProjectChanged: none, onRenderStarted: none,
    onProjectOpened: subscribe(openedListeners),
  },
  workbench: {
    state: async () => workbenchState,
    start: async (input: { task: string }) => { calls.push(`workbench.start ${input.task.split(":")[0]}`); return terminal; },
    snapshot: async () => { throw new Error("No terminal sessions"); },
    onEvent: none, onShortcut: none,
  },
  onDashboardChanged: subscribe(dashboardListeners),
};
const bridge = {
  ...demo,
  ...(mode === "desktop" ? desktopOnly : {}),
  mode,
  editor: { ...demo.editor, list: () => { calls.push("editor.list"); return demo.editor.list(); } },
  request: (method: string, args?: Record<string, string>) => {
    calls.push(`request ${method}`);
    return demo.request(method as Parameters<DashboardBridge["request"]>[0], args);
  },
  loadDashboard: () => { calls.push("loadDashboard"); return demo.loadDashboard(); },
  saveDashboard: (value: Dashboard, expected?: string) => {
    calls.push(`saveDashboard ${expected}`);
    return demo.saveDashboard(value, expected);
  },
} as unknown as DashboardBridge;
Object.assign(window, {
  appShell: {
    bridge,
    calls,
    changeDashboard: (value: Dashboard) => dashboardListeners.forEach((callback) => callback(value)),
    openProject: (project: EditorProject) => openedListeners.forEach((callback) => callback(project)),
  },
});
createRoot(document.getElementById("root")!).render(
  <ShortcutsProvider host={bridge.workbench}><App bridge={bridge} /></ShortcutsProvider>,
);
