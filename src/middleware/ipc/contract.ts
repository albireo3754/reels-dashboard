import type { EditorBridge, AgentUiBridge } from "../../shared/editor";
import type { Dashboard } from "../../domain/content/project";
import type { CommandMethod, Arguments } from "../../domain/photos/native-protocol";
import type { TerminalSetting } from "../../domain/workbench/terminal-setting";

export interface OpenDocument {
  path: string;
  data: unknown;
}
export interface DashboardBridge {
  readonly muse?: import("../../shared/muse-chat").MuseBridge;
  readonly episodeTranscription?: import("../../shared/episode-transcription").EpisodeTranscriptionBridge;
  readonly callShorts?: import("../../shared/call-shorts").CallShortsBridge;
  readonly apiCredits?: import("../../shared/api-credit").ApiCreditBridge;
  readonly meetingNotes?: import("../../shared/meeting-notes").MeetingNotesBridge;
  readonly editsFinalShare?: import("../../shared/edits-final-share").EditsFinalShareBridge;
  readonly instagramInsights?: import("../../shared/instagram-insights").InstagramInsightsBridge;
  readonly youtubeMetrics?: import("../../shared/youtube-metrics").YoutubeMetricsBridge;
  readonly planning?: import("../../shared/planning").PlanningBridge;
  /** Read-only after-work queue summary; absent in the web demo and shared read-only views. */
  readonly autopilot?: import("../../shared/autopilot").AutopilotBridge;
  readonly coverPreferences?: import("../../shared/clip-upload").CoverPreferencesBridge;
  readonly clipUpload?: import("../../shared/clip-upload").ClipUploadBridge;
  readonly icloud?: import("../../shared/icloud-delivery").ICloudBridge;
  /** Saved multi-date Photos capture lists and review state (desktop profile). */
  readonly photosCatalog?: import("../../shared/photos-catalog").PhotosCatalogBridge;
  /** Reports of the daily Photos sync (desktop profile). */
  readonly photosSync?: import("../../shared/photos-sync").PhotosSyncBridge;
  readonly executionLogs?: import("../../shared/lib/execution-log").ExecutionLogBridge;
  readonly workflow?: import("../../shared/workflow").WorkflowBridge;
  readonly blog?: import("../../shared/blog").BlogBridge;
  readonly analysis?: import("../../shared/media-analysis").AnalysisBridge;
  readonly projects?: {
    merge(
      input: import("../../shared/production-project").MergeProjectsInput,
    ): Promise<{ dashboard: Dashboard; backupPath: string }>;
    linkEdit(
      input: import("../../shared/production-project").LinkEditInput,
    ): Promise<Dashboard>;
    listEdits(): Promise<
      Array<
        import("../../shared/production-project").EditRef & {
          title: string;
          ownerId?: string;
        }
      >
    >;
    /** Run progress derived from the unified store; null before the profile is migrated. */
    progress?(): Promise<import("../../shared/project-progress").ProgressSnapshot | null>;
  };
  readonly routeMap?: import("../../shared/route-map").RouteMapBridge;
  readonly cardNews?: import("../../shared/card-news").CardNewsBridge;
  readonly workbench?: import("../../shared/workbench").WorkbenchBridge;
  /** Settings toggle for the terminal workspace (desktop only; applies on restart). */
  readonly terminalSetting?: {
    get(): Promise<TerminalSetting>;
    set(enabled: boolean): Promise<TerminalSetting>;
    relaunch(): Promise<void>;
  };
  readonly mobileBriefing?: {
    status(): Promise<import("../../shared/mobile-briefing").MobileBriefingStatus>;
    open(): Promise<void>;
  };
  readonly contentMedia?: import("../../shared/content-media").ContentMediaBridge;
  readonly editor: EditorBridge;
  readonly agent?: AgentUiBridge;
  readonly mode: "desktop" | "demo" | "web";
  /** True in an unpackaged source build (npm start); shown as a DEV badge. */
  readonly devBuild?: boolean;
  request<T = unknown>(method: CommandMethod, args?: Arguments): Promise<T>;
  saveDocument(name: string, data: unknown): Promise<string>;
  openDocument(): Promise<OpenDocument | null>;
  chooseDestination(): Promise<string | null>;
  imageURL(path: string): Promise<string>;
  loadDashboard(): Promise<Dashboard>;
  saveDashboard(value: Dashboard, expectedUpdatedAt?: string): Promise<void>;
  onDashboardChanged?(callback: (value: Dashboard) => void): () => void;
  revealResource?(projectId: string, resourcePath: string): Promise<void>;
  exportSnapshot(): Promise<string | null>;
  syncSnapshot(
    endpoint: string,
    token: string,
  ): Promise<{ generatedAt: string; count: number }>;
}
declare global {
  interface Window {
    reels?: DashboardBridge;
  }
}
