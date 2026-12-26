import type { InstagramSnapshot } from "../../../domain/insights/instagram-insights";
import type { EditsBridge } from "../../../domain/publishing/edits";
import type { BlogPublishCliInput, BlogPublishLaunch } from "../../../domain/blog/blog-publication";
import type { BlogCommentCreateInput, BlogCommentDeleteInput, BlogCommentListInput, BlogCommentUpdateInput } from "../../../domain/blog/blog-comments";
import type { MergeProjectsInput, LinkEditInput } from "../../../domain/content/production-project";
import type { ContentInput } from "../../../domain/content/local-resources";
import type {
  EditorBridge,
  EditorProject,
  EditSettings,
  RenderJob,
} from "../../../domain/editing/editor";
import type { CommandMethod, Arguments } from "../../../domain/photos/native-protocol";
import type { Dashboard } from "../../../domain/content/project";
import type { AgentSession } from "../../../domain/editing/agent-session";
import type { RunRecord } from "../../../domain/content/project-progress";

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
  publishInstagram?: (input: import("../../../domain/publishing/instagram-publish").InstagramPublishInput) => Promise<unknown>;
  edits?: EditsBridge;
  youtubeMetrics?: Pick<import("../../../domain/insights/youtube-metrics").YoutubeMetricsBridge, "get" | "refresh" | "setWatch">;
  latestInstagramSnapshot?: () => Promise<InstagramSnapshot | null>;
  instagramInsights?: Pick<import("../../../domain/insights/instagram-insights").InstagramInsightsBridge, "get" | "refresh" | "setTopics">;
  planning?: import("../../../domain/planning/planning").PlanningBridge;
  coverPreferences?: import("../../../domain/publishing/clip-upload").CoverPreferencesBridge;
  clipUpload?: import("../../../domain/publishing/clip-upload").ClipUploadBridge;
  gif?: import("../../../domain/editing/gif-convert").GifConvertBridge;
  slowmo?: import("../../../domain/editing/slowmo").SlowmoBridge;
  downloads?: import("../../../domain/publishing/icloud-download").DownloadPort;
  icloud?: import("../../../domain/publishing/icloud-delivery").ICloudBridge;
  forms?: import("../../../domain/workflow/workflow").WorkflowBridge;
  inputForms?: {open(input:unknown):Promise<unknown>};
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
  transcription?: import("../../../domain/transcription/transcription").TranscriptionPort;
  analysisSelection?: import("../../../domain/analysis/analysis-selection").SelectionPort;
  analysis?: Pick<import("../../../domain/analysis/media-analysis").AnalysisBridge, "providers" | "start" | "search" | "correct">;
  editor: AgentEditorPort;
  session: AgentSession;
  dashboard(): Promise<Dashboard>;
  /** Workflow run records from the unified store; undefined before the profile is migrated. */
  runRecords?(): Promise<RunRecord[] | undefined>;
  content: {
    merge?(input: MergeProjectsInput): Promise<unknown>;
    linkEdit?(input: LinkEditInput): Promise<unknown>;
    listEdits?(): Promise<readonly unknown[]>;
    scanOrphanEdits?(): Promise<unknown>;
    get(projectId: string): Promise<unknown>;
    upsert(content: ContentInput, expectedUpdatedAt: string): Promise<unknown>;
    setPublication?(
      input: import("../../../domain/content/local-resources").SetPublicationInput,
    ): Promise<unknown>;
    setSourceBoard?(input: import("../../../domain/content/source-board").SetSourceBoardInput): Promise<unknown>;
    setPitches?(input: import("../../../domain/content/topic-pitch").SetPitchesInput): Promise<unknown>;
    decidePitch?(input: import("../../../domain/content/topic-pitch").DecidePitchInput): Promise<unknown>;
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
  photosCatalog?: import("../../../domain/photos/photos-catalog").PhotosCatalogBridge;
  /** Reports of the daily Photos sync. */
  photosSync?: Pick<import("../../../domain/photos/photos-sync").PhotosSyncBridge, "get">;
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
