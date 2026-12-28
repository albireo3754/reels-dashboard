import { createRoot } from "react-dom/client";
import "../../../src/frontend/ui/tokens.css";
import "../../../src/frontend/ui/components.css";
import { App } from "../../../src/frontend/shell/App";
import { ShortcutsProvider } from "../../../src/frontend/ui/shortcuts";
import "../../../src/frontend/shell/styles.css";
import type { DashboardBridge } from "../../../src/middleware/ipc/contract";
import { createDemoBridge } from "../../../src/middleware/ipc/demo/demo";
import type { Dashboard } from "../../../src/domain/content/project";
import type { ApiCredit, ApiCreditBridge, CreditProvider } from "../../../src/domain/credit/api-credit";
import type { ApiKeyRead, ApiKeyStatus } from "../../../src/domain/credit/api-key";
import type { EditorProject } from "../../../src/domain/editing/editor";

const query = new URLSearchParams(location.search);
const impersonatedMode = (query.get("mode") ?? "demo") as DashboardBridge["mode"];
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
/** `?keys=` picks what the main process would answer for OpenAI; Claude has no key. `&save=fail` makes every write fail. */
const none$: ApiKeyRead = { source: null, tail: "" };
const env: ApiKeyRead = { source: "env", tail: "e5F6" }, saved: ApiKeyRead = { source: "settings", tail: "a1B2" };
const keyStates: Record<string, Partial<ApiKeyStatus>> = {
  none: {},
  saved: { active: saved, stored: true },
  "saved-over-env": { active: saved, stored: true, fallback: env },
  env: { active: env, fallback: env },
  "env-format": { active: { source: "env", tail: "", block: "format" } },
  "env-proxy": { active: { source: "env", tail: "", block: "unofficial-address" } },
  "file-unsafe": { active: { source: "file", tail: "", block: "unsafe-file" } },
  unreadable: { active: { source: "settings", tail: "", block: "stored-unreadable" }, stored: true },
  pinned: { active: { source: "file", tail: "c3D4" }, fallback: { source: "file", tail: "c3D4" }, stored: true, pinned: true },
  "pinned-missing": { active: { source: "file", tail: "", block: "missing-file" }, pinned: true },
};
const keyStatus = (provider: CreditProvider, more: Partial<ApiKeyStatus> = {}): ApiKeyStatus =>
  ({ provider, active: none$, stored: false, fallback: none$, pinned: false, ...more });
let keys = [keyStatus("openai", keyStates[query.get("keys") ?? "none"]), keyStatus("claude")];
const changeKey = (provider: CreditProvider, change: (status: ApiKeyStatus) => ApiKeyStatus) => {
  if (query.get("save") === "fail") return { ok: false, issue: "not-saved" } as const;
  keys = keys.map((status) => (status.provider === provider ? change(status) : status));
  return { ok: true, keys } as const;
};
const apiCredits: ApiCreditBridge = {
  list: async () => !query.has("keys") ? [] : keys.map(({ provider, active }): ApiCredit => {
    const ready = active.source !== null && !active.block;
    return {
      provider, status: "unknown", ready, enabled: ready, reason: ready ? "no-observation" : "no-key",
      features: [{ id: "meeting-notes", label: "전사·회의록", switchName: "", on: true, callable: ready, spentUsd: 0 }],
    };
  }),
  record: async () => [],
  keys: async () => keys,
  saveKey: async ({ provider, value }) => {
    calls.push(`apiCredits.saveKey ${provider} ${value}`);
    return changeKey(provider, (status) => ({ ...status, active: { source: "settings", tail: value.slice(-4) }, stored: true }));
  },
  removeKey: async (provider) => {
    calls.push(`apiCredits.removeKey ${provider}`);
    return changeKey(provider, (status) => ({ ...status, active: status.fallback, stored: false }));
  },
};
const packagedAppOnly = {
  callShorts: { status: async () => ({ notes: "connected", inbox: "/demo/inbox", inboxCount: 0, recent: [] }) },
  meetingNotes: { transcribe: async () => null, summarize: async () => { throw new Error("UNSUPPORTED"); } },
  apiCredits,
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
  ...(impersonatedMode === "desktop" ? packagedAppOnly : {}),
  mode: impersonatedMode,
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
