import type { EditorBridge, AgentUiBridge } from "../../domain/editing/editor";
import type { Dashboard } from "../../domain/content/project";
import type { CommandMethod, Arguments } from "../../domain/photos/native-protocol";
import type { TerminalSetting } from "../../domain/workbench/terminal-setting";

export interface OpenDocument {
  path: string;
  data: unknown;
}
export interface DashboardBridge {
  readonly operations?: import("../../domain/scheduler/operations").OperationsBridge;
  readonly monitoring?: import("../../domain/insights/monitoring").MonitoringBridge;
  readonly muse?: import("../../domain/workbench/muse-chat").MuseBridge;
  readonly episodeTranscription?: import("../../domain/transcription/episode-transcription").EpisodeTranscriptionBridge;
  readonly callShorts?: import("../../domain/transcription/call-shorts").CallShortsBridge;
  readonly apiCredits?: import("../../domain/credit/api-credit").ApiCreditBridge;
  readonly meetingNotes?: import("../../domain/transcription/meeting-notes").MeetingNotesBridge;
  readonly editsFinalShare?: import("../../domain/publishing/edits-final-share").EditsFinalShareBridge;
  readonly instagramInsights?: import("../../domain/insights/instagram-insights").InstagramInsightsBridge;
  readonly youtubeMetrics?: import("../../domain/insights/youtube-metrics").YoutubeMetricsBridge;
  readonly planning?: import("../../domain/planning/planning").PlanningBridge;
  /** Read-only after-work queue summary; absent in the web demo and shared read-only views. */
  readonly autopilot?: import("../../domain/autopilot/autopilot").AutopilotBridge;
  readonly coverPreferences?: import("../../domain/publishing/clip-upload").CoverPreferencesBridge;
  readonly clipUpload?: import("../../domain/publishing/clip-upload").ClipUploadBridge;
  readonly icloud?: import("../../domain/publishing/icloud-delivery").ICloudBridge;
  /** Saved multi-date Photos capture lists and review state (desktop profile). */
  readonly photosCatalog?: import("../../domain/photos/photos-catalog").PhotosCatalogBridge;
  /** Reports of the daily Photos sync (desktop profile). */
  readonly photosSync?: import("../../domain/photos/photos-sync").PhotosSyncBridge;
  readonly executionLogs?: import("../../shared/lib/execution-log").ExecutionLogBridge;
  readonly workflow?: import("../../domain/workflow/workflow").WorkflowBridge;
  readonly blog?: import("../../domain/blog/blog").BlogBridge;
  readonly analysis?: import("../../domain/analysis/media-analysis").AnalysisBridge;
  readonly projects?: {
    merge(
      input: import("../../domain/content/production-project").MergeProjectsInput,
    ): Promise<{ dashboard: Dashboard; backupPath: string }>;
    linkEdit(
      input: import("../../domain/content/production-project").LinkEditInput,
    ): Promise<Dashboard>;
    listEdits(): Promise<
      Array<
        import("../../domain/content/production-project").EditRef & {
          title: string;
          ownerId?: string;
        }
      >
    >;
    /** Run progress derived from the unified store; null before the profile is migrated. */
    progress?(): Promise<import("../../domain/content/project-progress").ProgressSnapshot | null>;
  };
  readonly routeMap?: import("../../domain/photos/route-map").RouteMapBridge;
  readonly cardNews?: import("../../domain/editing/card-news").CardNewsBridge;
  readonly workbench?: import("../../domain/workbench/workbench").WorkbenchBridge;
  /** Settings toggle for the terminal workspace (desktop only; applies on restart). */
  readonly terminalSetting?: {
    get(): Promise<TerminalSetting>;
    set(enabled: boolean): Promise<TerminalSetting>;
    relaunch(): Promise<void>;
  };
  readonly mobileBriefing?: {
    status(): Promise<import("../../domain/briefing/mobile-briefing").MobileBriefingStatus>;
    open(): Promise<void>;
  };
  readonly contentMedia?: import("../../domain/editing/content-media").ContentMediaBridge;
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
