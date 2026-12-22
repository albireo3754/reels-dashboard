import type { InstagramSnapshot } from "../../../shared/instagram-insights";
import type { EditsBridge } from "../../../shared/edits";
import type { BlogPublishCliInput, BlogPublishLaunch } from "../../../shared/blog-publication";
import type {
  BlogCommentCreateInput,
  BlogCommentDeleteInput,
  BlogCommentListInput,
  BlogCommentUpdateInput,
} from "../../../shared/blog-comments";
import type { MergeProjectsInput, LinkEditInput } from "../../../shared/production-project";
import type { ContentInput } from "../../../shared/local-resources";
import type {
  EditorBridge,
  EditorProject,
  EditSettings,
  RenderJob,
} from "../../../shared/editor";
import type {
  CommandMethod,
  Arguments,
  Dashboard,
} from "../../../shared/contracts";
import type { AgentSession } from "../../../entities/agent-session";
import type { RunRecord } from "../../../shared/project-progress";

export interface AgentEditorPort extends EditorBridge {
  busy: boolean;
  importVideo(path: string, settings?: EditSettings): Promise<EditorProject>;
  importPhotosBundle?(input: {
    projectId: string;
    groupId: string;
    indexRunId: string;
    assetIds?: string[];
  }): Promise<unknown>;
  activeJobs(): RenderJob[];
  previewArtifact(
    project: EditorProject,
    time: number,
    kind: "video" | "cover",
    coverBaseline?: boolean,
  ): Promise<{ image: string; manifest: unknown }>;
  render(
    project: EditorProject,
    output: string,
    target: "video" | "cover" | "both",
  ): Promise<RenderJob | null>;
}

export interface AgentPorts {
  publishInstagram?: (input: import("../../../shared/instagram-publish").InstagramPublishInput) => Promise<unknown>;
  edits?: EditsBridge;
  youtubeMetrics?: Pick<import("../../../shared/youtube-metrics").YoutubeMetricsBridge, "get" | "refresh" | "setWatch">;
  latestInstagramSnapshot?: () => Promise<InstagramSnapshot | null>;
  instagramInsights?: Pick<import("../../../shared/instagram-insights").InstagramInsightsBridge, "get" | "refresh" | "setTopics">;
  planning?: import("../../../shared/planning").PlanningBridge;
  coverPreferences?: import("../../../shared/clip-upload").CoverPreferencesBridge;
  clipUpload?: import("../../../shared/clip-upload").ClipUploadBridge;
  gif?: import("../../../shared/gif-convert").GifConvertBridge;
  slowmo?: import("../../../shared/slowmo").SlowmoBridge;
  downloads?: import("../../../shared/icloud-download").DownloadPort;
  icloud?: import("../../../shared/icloud-delivery").ICloudBridge;
  forms?: import("../../../shared/workflow").WorkflowBridge;
  inputForms?: { open(input: unknown): Promise<unknown> };
  blog?: {
    publish?(input: BlogPublishCliInput): Promise<BlogPublishLaunch>;
    extract(input: unknown): Promise<unknown>;
    results(): Promise<unknown>;
    link(directory: string): Promise<unknown>;
    unlink(id: string): Promise<unknown>;
  };
  blogComments?: {
    list(input: BlogCommentListInput): Promise<unknown>;
    create(input: BlogCommentCreateInput): Promise<unknown>;
    update(input: BlogCommentUpdateInput): Promise<unknown>;
    remove(input: BlogCommentDeleteInput): Promise<unknown>;
  };
  scheduler?: {
    get(input: unknown): Promise<unknown>;
    set(input: unknown): Promise<unknown>;
    runNow(input: unknown): Promise<unknown>;
    runs(input: unknown): Promise<unknown>;
  };
  transcription?: import("../../../shared/transcription").TranscriptionPort;
  analysisSelection?: import("../../../shared/analysis-selection").SelectionPort;
  analysis?: Pick<import("../../../shared/media-analysis").AnalysisBridge, "providers" | "start" | "search" | "correct">;
  editor: AgentEditorPort;
  session: AgentSession;
  dashboard(): Promise<Dashboard>;
  /** Workflow run records from the unified store; undefined before the profile is migrated. */
  runRecords?(): Promise<RunRecord[] | undefined>;
  content: {
    merge?(input: MergeProjectsInput): Promise<unknown>;
    linkEdit?(input: LinkEditInput): Promise<unknown>;
    listEdits?(): Promise<unknown>;
    scanOrphanEdits?(): Promise<unknown>;
    get(projectId: string): Promise<unknown>;
    upsert(content: ContentInput, expectedUpdatedAt: string): Promise<unknown>;
    setPublication?(
      input: import("../../../shared/local-resources").SetPublicationInput,
    ): Promise<unknown>;
    setSourceBoard?(input: import("../../../shared/source-board").SetSourceBoardInput): Promise<unknown>;
    setPitches?(input: import("../../../shared/topic-pitch").SetPitchesInput): Promise<unknown>;
    decidePitch?(input: import("../../../shared/topic-pitch").DecidePitchInput): Promise<unknown>;
    listFolder(
      directory: string,
      offset: number,
      limit: number,
    ): Promise<unknown>;
  };
  preview(
    project: EditorProject,
    time: number,
    kind: "video" | "cover",
  ): Promise<{
    image: string;
    manifest: unknown;
    displaySize: { width: number; height: number };
  }>;
  open(project: EditorProject): void;
  photos(method: CommandMethod, args: Arguments): Promise<unknown>;
  /** Saved multi-date Photos catalog shared by the desktop UI and MCP. */
  photosCatalog?: import("../../../shared/photos-catalog").PhotosCatalogBridge;
}

export type OptionalAgentPort = Exclude<
  keyof AgentPorts,
  "editor" | "session" | "dashboard" | "runRecords" | "content" | "preview" | "open" | "photos"
>;

export function requirePort<K extends OptionalAgentPort>(
  ports: AgentPorts,
  name: K,
): NonNullable<AgentPorts[K]> {
  const value = ports[name];
  if (!value) throw new Error("UNSUPPORTED");
  return value;
}

/** Sentinel returned by domain dispatchers when a tool belongs to another handler. */
export const NOT_HANDLED = Symbol("agent-tool-not-handled");
