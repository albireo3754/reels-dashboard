import { Fragment, type ReactNode } from "react";
import type { DashboardBridge } from "../../middleware/ipc/contract";
import { BlogWorkspace } from "../features/blog-workspace";
import { CardNews } from "../features/card-news";
import { InstagramInsights } from "../features/instagram-insights";
import { MonitoringScreen } from "../features/monitoring/MonitoringScreen";
import { PublicationCalendar } from "../features/publication-calendar";
import { YoutubeMetrics } from "../features/youtube-metrics";
import { Editor } from "../screens/editor/Editor";
import type { Tab } from "../screens/pages";
import { LibraryScreen } from "../screens/photos/LibraryScreen";
import { TransfersScreen } from "../screens/photos/TransfersScreen";
import { SettingsScreen } from "../screens/settings/SettingsScreen";
import { CallShortsPanel } from "../screens/transcription/CallShortsPanel";
import { CallShortsPipelinePanel } from "../screens/transcription/CallShortsPipelinePanel";
import { MeetingNotesPanel } from "../screens/transcription/MeetingNotesPanel";
import { DashboardHeading, DashboardNowMaking, DashboardScreen } from "./DashboardScreen";
import { ExecutionLogsPanel } from "./ExecutionLogs";
import { DesktopOnlyNotice, PhotosConnectionStrip } from "./PhotosConnectionStrip";
import type { Shell } from "./use-shell";

/** One screen of the app. Its words are in screens/pages.ts; this is how the shell shows it. */
type ShellTab = {
  /** Whether the menu lists it for this bridge. Left out, every bridge has it. */
  available?: (bridge: DashboardBridge) => boolean;
  /**
   * Mounted from the start and only hidden while another tab shows, so unsaved edits and open documents survive.
   * Every other screen mounts on arrival and unmounts on leaving.
   */
  kept?: true;
  /** Beside the page title. */
  heading?: (shell: Shell) => ReactNode;
  /** Above and below the messages of the shell, ahead of the body. */
  aboveNotices?: (shell: Shell) => ReactNode;
  belowNotices?: (shell: Shell) => ReactNode;
  body?: (shell: Shell) => ReactNode;
};

const connectionStrip = ({ photosConnection, status }: Shell) => (
  <PhotosConnectionStrip connection={photosConnection} busy={!!status.busy} />
);

export const tabs: Record<Tab, ShellTab> = {
  dashboard: {
    heading: (shell) => <DashboardHeading shell={shell} />,
    aboveNotices: ({ bridge, apiCredits, requests }) =>
      bridge.mode === "desktop" &&
      bridge.meetingNotes && (
        <MeetingNotesPanel
          bridge={bridge.meetingNotes}
          credits={apiCredits.credits}
          load={apiCredits.load}
          onConnect={() => requests.openApiKey("openai")}
        />
      ),
    belowNotices: (shell) => <DashboardNowMaking shell={shell} />,
    body: (shell) => <DashboardScreen shell={shell} />,
  },
  calendar: {
    available: (bridge) => bridge.mode !== "web",
    body: ({ bridge, dashboard }) => (
      <PublicationCalendar api={bridge.planning} projects={dashboard.value.projects} />
    ),
  },
  insights: {
    available: (bridge) => bridge.mode !== "web",
    body: ({ bridge, dashboard }) => (
      <>
        <InstagramInsights
          api={bridge.instagramInsights}
          projects={dashboard.value.projects}
          demo={bridge.mode === "demo"}
          onProject={dashboard.editing.start}
        />
        <YoutubeMetrics api={bridge.youtubeMetrics} />
      </>
    ),
  },
  monitoring: {
    available: (bridge) => !!bridge.monitoring,
    body: ({ bridge }) => bridge.monitoring && <MonitoringScreen api={bridge.monitoring} />,
  },
  library: {
    body: (shell) =>
      shell.readOnly ? (
        <DesktopOnlyNotice />
      ) : (
        <LibraryScreen
          photo={shell.photo}
          actions={shell.photoActions}
          connection={connectionStrip(shell)}
          status={shell.photosConnection.status}
          busy={shell.status.busy}
          canIndex={shell.photosConnection.canIndex}
          editorRendering={shell.editorRendering}
          run={shell.status.run}
          bridge={shell.bridge}
        />
      ),
  },
  editor: {
    kept: true,
    body: ({ bridge, tab, requests, dashboard, setEditorRendering }) => (
      <Editor
        bridge={bridge.editor}
        agent={bridge.agent}
        mode={bridge.mode}
        incoming={requests.editorProject}
        requestedEdit={requests.videoEdit}
        active={tab === "editor"}
        onRenderingChange={setEditorRendering}
        onDashboardChange={dashboard.refresh}
      />
    ),
  },
  cards: {
    kept: true,
    body: ({ bridge, tab, requests }) => (
      <CardNews api={bridge.cardNews} active={tab === "cards"} requestedEdit={requests.cardNewsEdit} />
    ),
  },
  blog: {
    kept: true,
    body: ({ bridge, tab, requests, dashboard, terminal }) => (
      <BlogWorkspace
        requestedEditor={requests.manuscript}
        requestedRecall={requests.recall}
        api={bridge.blog}
        media={bridge.contentMedia}
        projects={dashboard.value.projects}
        active={tab === "blog"}
        onOpenTerminal={bridge.workbench ? () => terminal.setMode("open") : undefined}
        onStartTerminal={bridge.workbench ? terminal.startSession : undefined}
      />
    ),
  },
  transfers: {
    body: ({ readOnly, photo, photoActions, status, setTab }) =>
      readOnly ? (
        <DesktopOnlyNotice />
      ) : (
        <TransfersScreen photo={photo} actions={photoActions} busy={status.busy} setTab={setTab} />
      ),
  },
  logs: {
    available: (bridge) => !!bridge.executionLogs,
    body: ({ bridge }) => bridge.executionLogs && <ExecutionLogsPanel bridge={bridge.executionLogs} />,
  },
  shorts: {
    available: (bridge) => bridge.mode === "desktop" && !!bridge.callShorts,
    aboveNotices: ({ bridge }) =>
      bridge.mode === "desktop" &&
      bridge.callShorts && (
        <>
          <CallShortsPipelinePanel bridge={bridge.callShorts} />
          {bridge.callShorts.preview && <CallShortsPanel bridge={bridge.callShorts} />}
        </>
      ),
  },
  settings: {
    body: (shell) => (
      <SettingsScreen
        readOnly={shell.readOnly}
        connection={connectionStrip(shell)}
        nativeNotice={<DesktopOnlyNotice />}
        bridge={shell.bridge}
        dashboard={shell.dashboard.value}
        busy={shell.status.busy}
        run={shell.status.run}
        setNotice={shell.status.setNotice}
        endpoint={shell.sync.endpoint}
        setEndpoint={shell.sync.setEndpoint}
        token={shell.sync.token}
        setToken={shell.sync.setToken}
        onApiKeysChanged={shell.apiCredits.load}
        apiKeyRequest={shell.requests.apiKeyRequest}
        onApiKeyRequestDone={shell.requests.clearApiKeyRequest}
      />
    ),
  },
};

/** The left menu, top to bottom; ⌘1-9 count along it. Settings is opened from the toolbar. */
const menuOrder: Tab[] = [
  "dashboard", "calendar", "insights", "library", "editor", "cards", "blog", "transfers", "logs", "shorts",
  "monitoring",
];
export const menuTabs = (bridge: DashboardBridge) => menuOrder.filter((id) => tabs[id].available?.(bridge) ?? true);

/** The order of the bodies in the page. The terminal drawer sits between the two groups. */
export const bodiesBeforeTerminal: Tab[] = ["dashboard", "library"];
export const bodiesAfterTerminal: Tab[] = [
  "editor", "cards", "blog", "calendar", "insights", "monitoring", "logs", "transfers", "settings",
];

export function TabBodies({ order, shell }: { order: Tab[]; shell: Shell }) {
  return order.map((id) => {
    const { kept, body } = tabs[id];
    const active = shell.tab === id;
    if (kept)
      return (
        <div key={id} hidden={!active}>
          {body?.(shell)}
        </div>
      );
    return active && <Fragment key={id}>{body?.(shell)}</Fragment>;
  });
}
