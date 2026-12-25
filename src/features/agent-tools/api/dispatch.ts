import { instagramReelList, type InstagramSnapshot } from "../../../domain/insights/instagram-insights";
import { findPhotos } from "../../../domain/photos/photos-find";
import type { EditsBridge, EditsToolName } from "../../../domain/publishing/edits";
import type { BlogPublishCliInput, BlogPublishLaunch } from "../../../domain/blog/blog-publication";
import type { BlogCommentCreateInput, BlogCommentDeleteInput, BlogCommentListInput, BlogCommentUpdateInput } from "../../../domain/blog/blog-comments";
import {inputFormTools} from "../../../shared/input-form-tools";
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
import { AgentSession, patchProject } from "../../../domain/editing/agent-session";
import { toolDefinitions, type ToolName } from "../model/tools";
import { projectState } from "../../../domain/content/project-state";
import { topicBoard, topicGaps } from "../../../domain/content/topic-pitch";
import { finishedBlogRuns, weeklyGoalsView } from "../../../domain/planning/weekly-goals";
import { finishedBlogProjects, projectProgress, type RunRecord } from "../../../domain/content/project-progress";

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
/**
 * Finished built-in blog runs for the posting queue: from the unified store's run records, or
 * before the profile is migrated from the workflow server (without it the queue uses its older rule).
 */
async function queueSignals(ports: Pick<AgentPorts, "forms" | "runRecords">) {
  const records = await ports.runRecords?.();
  if (records) return { finishedBlogs: finishedBlogProjects(records) };
  return { finishedBlogs: finishedBlogRuns(await ports.forms?.request("list").catch(() => null)) };
}
/** Each card's derived run progress (empty before the profile is migrated). */
async function progressList(ports: Pick<AgentPorts, "runRecords">) {
  return [...projectProgress((await ports.runRecords?.()) ?? []).values()];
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
    listEdits?(): Promise<unknown>;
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
async function listInstagramReels(ports: AgentPorts, dashboard: Dashboard) {
  const empty = { asOf: null, mayBePartial: true, total: null, unlinked: null, items: [] };
  if (!ports.latestInstagramSnapshot) return { ...empty, status: "unavailable" };
  try {
    const snapshot = await ports.latestInstagramSnapshot();
    return snapshot
      ? instagramReelList(snapshot, dashboard.projects)
      : { ...empty, status: "no_snapshot" };
  } catch {
    // A missing or corrupt private cache must not block the rest of the board.
    return { ...empty, status: "read_error" };
  }
}

export function createAgentDispatch(ports: AgentPorts) {
  const { editor, session } = ports;
  const port = <K extends "youtubeMetrics" | "instagramInsights" | "planning" | "coverPreferences" | "icloud" | "downloads" | "blog" | "blogComments" | "scheduler" | "transcription" | "analysis" | "analysisSelection" | "photosCatalog" | "photosSync">(
    name: K,
  ): NonNullable<AgentPorts[K]> => {
    const value = ports[name];
    if (!value) throw new Error("UNSUPPORTED");
    return value;
  };
  async function current(id: string, expected: string) {
    session.assertWritable(id);
    const project = await editor.load(id);
    if (project.updatedAt !== expected)
      throw new Error("STALE_PROJECT: 프로젝트를 다시 조회해주세요.");
    return project;
  }
  return async (name: string, args: unknown): Promise<unknown> => {
    if (!Object.hasOwn(toolDefinitions, name))
      throw new Error("UNKNOWN_TOOL: 지원하지 않는 도구예요.");
    const input = toolDefinitions[name as ToolName].input.parse(args) as any;
    if (name.startsWith("reels_edits_")) {
      if (!ports.edits) throw new Error("EDITS_UNAVAILABLE: desktop Edits service is not connected");
      return ports.edits.request(name as EditsToolName, input);
    }
    const formTool = inputFormTools.find(tool=>tool[1]===name);
    if(formTool){if(!ports.forms)throw new Error("UNSUPPORTED");return ports.forms.request(formTool[0],input);}
    switch (name as ToolName) {
      case "reels_get_youtube_metrics":
        return port("youtubeMetrics").get(input);
      case "reels_refresh_youtube_metrics":
        session.assertWritable();
        return port("youtubeMetrics").refresh();
      case "reels_set_youtube_watch":
        session.assertWritable();
        return port("youtubeMetrics").setWatch(input.videos);
      case "reels_get_instagram_insights":
        return port("instagramInsights").get(input);
      case "reels_refresh_instagram_insights":
        session.assertWritable();
        return port("instagramInsights").refresh();
      case "reels_set_instagram_topics":
        session.assertWritable();
        return port("instagramInsights").setTopics(input.topics);
      case "reels_get_planning":
        return port("planning").get();
      case "reels_sync_planning":
        return port("planning").update(input);
      case "reels_get_weekly_goals":
        return weeklyGoalsView(await port("planning").get(), (await ports.dashboard()).projects, new Date(), await queueSignals(ports));
      case "reels_get_cover_preferences":
        return port("coverPreferences").get();
      case "reels_set_cover_preferences":
        return port("coverPreferences").set(input);
      case "reels_create_clip_upload_bundle":
        session.assertWritable();
        if (!ports.clipUpload) throw new Error("UNSUPPORTED");
        return ports.clipUpload.create(input);
      case "reels_convert_gif":
        session.assertWritable();
        if (!ports.gif) throw new Error("UNSUPPORTED");
        return ports.gif.convert(input);
      case "reels_start_slowmo":
        session.assertWritable();
        if (!ports.slowmo) throw new Error("UNSUPPORTED");
        return ports.slowmo.start(input);
      case "reels_get_slowmo_job":
        if (!ports.slowmo) throw new Error("UNSUPPORTED");
        return ports.slowmo.get(input.jobId);
      case "reels_cancel_slowmo":
        session.assertWritable();
        if (!ports.slowmo) throw new Error("UNSUPPORTED");
        return ports.slowmo.cancel(input.jobId);
      case "reels_set_project_outbound":
        session.assertWritable();
        return port("icloud").configure(input);
      case "reels_start_icloud_download": return port("downloads").start(input);
      case "reels_get_icloud_download_job": return port("downloads").get(input);
      case "reels_cancel_icloud_download": return port("downloads").cancel(input.jobId);
      case "reels_cleanup_icloud_download_copy": return port("downloads").cleanup(input.copyId);
      case "reels_icloud_status":
        return port("icloud").status(input.paths);
      case "reels_start_icloud_delivery":
        session.assertWritable();
        return port("icloud").start(input);
      case "reels_get_publish_readiness":
        return port("icloud").readiness(input);
      case "reels_get_icloud_delivery":
        return port("icloud").get(input.jobId);
      case "reels_open_input_form":
        if(!ports.inputForms)throw new Error("UNSUPPORTED");
        return ports.inputForms.open(input);
      case "reels_publish_instagram":
        if (input.dryRun || input.mode === "now") session.assertWritable();
        if (!ports.publishInstagram) throw new Error("UNSUPPORTED");
        return ports.publishInstagram(input);
      case "reels_publish_blog": {
        const blog = port("blog");
        if (!blog.publish) throw new Error("UNSUPPORTED");
        return blog.publish(input);
      }
      case "reels_extract_blog_reference":
        return port("blog").extract(input);
      case "reels_list_blog_references":
        return port("blog").results();
      case "reels_link_blog_reference":
        return port("blog").link(input.directory);
      case "reels_unlink_blog_reference":
        return port("blog").unlink(input.id);
      case "reels_list_blog_comments":
        return port("blogComments").list(input);
      case "reels_create_blog_comment":
        return port("blogComments").create(input);
      case "reels_update_blog_comment":
        return port("blogComments").update(input);
      case "reels_remove_blog_comment":
        return port("blogComments").remove(input);
      case "reels_get_schedules":
        return port("scheduler").get(input);
      case "reels_set_schedule":
        session.assertWritable();
        return port("scheduler").set(input);
      case "reels_run_schedule_now":
        session.assertWritable();
        return port("scheduler").runNow(input);
      case "reels_get_schedule_runs":
        return port("scheduler").runs(input);
      case "reels_get_analysis_selection":
        return port("analysisSelection").search(input);
      case "reels_run_analysis_selection":
        return port("analysisSelection").execute(input);
      case "reels_update_analysis_selection":
        return port("analysisSelection").update(input);
      case "reels_start_analysis":
        return port("analysis").start(input);
      case "reels_search_analysis":
        return port("analysis").search(input);
      case "reels_correct_analysis":
        return port("analysis").correct(input);

      case "reels_merge_projects":
        session.assertWritable();
        if (editor.busy) throw new Error("BUSY");
        if (!ports.content.merge) throw new Error("UNSUPPORTED");
        return ports.content.merge(input);
      case "reels_link_project_edit":
        session.assertWritable();
        if (editor.busy) throw new Error("BUSY");
        if (!ports.content.linkEdit) throw new Error("UNSUPPORTED");
        return ports.content.linkEdit(input);
      case "reels_scan_orphan_edits":
        if (!ports.content.scanOrphanEdits) throw new Error("UNSUPPORTED");
        return ports.content.scanOrphanEdits();
      case "reels_list_project_edits":
        if (!ports.content.listEdits) throw new Error("UNSUPPORTED");
        return ports.content.listEdits();
      case "reels_get_content": {
        const content = await ports.content.get(input.projectId);
        const progress = (await progressList(ports)).find((p) => p.projectId === input.projectId);
        return progress && content && typeof content === "object" ? { ...content, progress } : content;
      }
      case "reels_upsert_content":
        session.assertWritable();
        return ports.content.upsert(input.content, input.expectedUpdatedAt);
      case "reels_set_publication":
        session.assertWritable();
        if (!ports.content.setPublication) throw new Error("UNSUPPORTED");
        return ports.content.setPublication(input);
      case "reels_get_topic_board": {
        const projects = (await ports.dashboard()).projects;
        const gaps = ports.planning ? topicGaps(weeklyGoalsView(await ports.planning.get(), projects, new Date(), await queueSignals(ports))) : [];
        return topicBoard(projects, gaps);
      }
      case "reels_get_source_board": {
        const dashboard = await ports.dashboard();
        const project = dashboard.projects.find(p => p.id === input.projectId);
        if (!project) throw new Error("CONTENT_NOT_FOUND");
        return { projectId: project.id, updatedAt: dashboard.updatedAt, board: project.sourceBoard ?? null };
      }
      case "reels_set_source_board":
        session.assertWritable();
        if (!ports.content.setSourceBoard) throw new Error("UNSUPPORTED");
        return ports.content.setSourceBoard(input);
      case "reels_set_pitches":
        session.assertWritable();
        if (!ports.content.setPitches) throw new Error("UNSUPPORTED");
        return ports.content.setPitches(input);
      case "reels_decide_pitch":
        session.assertWritable();
        if (!ports.content.decidePitch) throw new Error("UNSUPPORTED");
        return ports.content.decidePitch(input);
      case "reels_list_local_media":
        return ports.content.listFolder(
          input.directory,
          input.offset,
          input.limit,
        );
      case "reels_get_app_state":
        return {
          context: session.context,
          busy: editor.busy,
          runtime: await editor.runtime(),
          jobs: editor.activeJobs(),
          icloudDownloads: await ports.downloads?.list() ?? { jobs: [], copies: [] },
          deliveries: await ports.icloud?.list() ?? [],
        };
      case "reels_list_projects": {
        const dashboard = await ports.dashboard();
        const now = new Date();
        return {
          instagramReels: await listInstagramReels(ports, dashboard),
          editorProjects: await editor.list(),
          dashboard,
          projectStates: dashboard.projects.map((p) => projectState(p, now)),
          projectStatesAt: now.toISOString(),
          // Derived from workflow runs; never stored on the card.
          projectProgress: await progressList(ports),
        };
      }
      case "reels_get_project":
        return editor.load(input.projectId);
      case "reels_open_project": {
        session.assertWritable();
        if (editor.busy)
          throw new Error(
            "EDITOR_BUSY: 진행 중인 편집 작업을 마친 뒤 열어주세요.",
          );
        const project = await editor.load(input.projectId);
        ports.open(project);
        return project;
      }
      case "reels_import_video": {
        const reuse = input.reuse
          ? await current(input.reuse.projectId, input.reuse.expectedUpdatedAt)
          : undefined;
        return editor.importVideo(input.sourcePath, reuse?.settings);
      }
      case "reels_update_project": {
        const project = await current(input.projectId, input.expectedUpdatedAt);
        return editor.save(
          patchProject(project, input.expectedUpdatedAt, input.patch),
        );
      }
      case "reels_set_cover_source":
        return editor.setCoverSource(
          await current(input.projectId, input.expectedUpdatedAt),
          input.remove ? null : (input.sourcePath ?? null),
        );
      case "reels_preview_frame": {
        const project = await current(input.projectId, input.expectedUpdatedAt);
        const time =
          input.kind === "cover" ? project.settings.cover.time : input.time;
        return ports.preview(project, time, input.kind);
      }
      case "reels_start_render":
        return editor.render(
          await current(input.projectId, input.expectedUpdatedAt),
          input.outputPath,
          input.target,
        );
      case "reels_get_render_job":
        return editor.job(input.jobId);
      case "reels_cancel_render":
        await editor.job(input.jobId);
        await editor.cancel(input.jobId);
        return editor.job(input.jobId);
      case "reels_list_templates":
        return {
          cover: [
            {
              id: "rosy-auto",
              sizing: "two-line shared size fitted to 80% width",
              alignment: "left",
              x: 0.07,
            },
            {
              id: "rosy-large",
              hookSize: 185,
              referenceWidth: 2160,
              alignment: "left",
              x: 0.07,
            },
            {
              id: "rosy-follow",
              alignment: "left",
              outputSize: [1080, 1920],
              signature: "editable English account and optional rose",
              fields: [
                "hook",
                "followCta",
                "followSignature",
                "followDarkness",
              ],
              output: "standalone closing-card PNG; no automatic append",
            },
          ],
          place: {
            materials: ["none", "tape", "rectangle"],
            group: "pin and description share one horizontal center",
            defaultX: 0.5,
          },
          semantics:
            "Cover hook/signature, place guide, and body captions are independent. Existing source text/audio is preserved; no automatic color grading or timeline cuts.",
        };
      case "reels_photos_status":
        return ports.photos("status", {});
      case "reels_photos_find":
        return findPhotos((method, args) => ports.photos(method, args), input);
      case "reels_photos_search":
        return photosSearchPage(await ports.photos("photos.search", {
          ...(input.text ? { text: input.text } : {}),
          ...(input.location ? { latitude: String(input.location.latitude), longitude: String(input.location.longitude), "radius-meters": String(input.location.radiusMeters) } : {}),
          ...(input.startDate ? { "start-date": input.startDate } : {}),
          ...(input.endDate ? { "end-date": input.endDate } : {}),
          "page-size": String(input.pageSize),
        }));
      case "reels_photos_search_page":
        return photosSearchPage(await ports.photos("photos.search.page", { "search-id": input.searchId, offset: String(input.offset), "page-size": String(input.pageSize) }));
      case "reels_photos_index":
        return ports.photos("sync", { date: input.date });
      case "reels_photos_groups":
        return ports.photos("groups.list", { level: input.level });
      case "reels_photos_group":
        return ports.photos("groups.show", {
          id: input.groupId,
          "index-run": input.indexRunId,
        });
      case "reels_photos_inspect":
        return ports.photos("groups.inspect", {
          id: input.groupId,
          "index-run": input.indexRunId,
          page: String(input.page),
          "page-size": String(input.pageSize),
          samples: String(input.pageSize),
        });
      case "reels_photos_catalog":
        return input.localDate
          ? port("photosCatalog").day({
              localDate: input.localDate,
              includeAssets: input.includeAssets,
            })
          : port("photosCatalog").overview();
      case "reels_photos_catalog_select":
        return port("photosCatalog").select(input);
      case "reels_photos_catalog_verify":
        return port("photosCatalog").verify({ localDate: input.localDate });
      case "reels_get_photos_sync":
        return port("photosSync").get(input);
      case "reels_import_photos_bundle":
        session.assertWritable();
        if (editor.busy) throw new Error("BUSY");
        if (!editor.importPhotosBundle) throw new Error("UNSUPPORTED");
        return editor.importPhotosBundle(input);
      case "reels_import_photos_video":
        return editor.fromPhotos({
          groupID: input.groupId,
          indexRunID: input.indexRunId,
          assetID: input.assetId,
        });
      case "reels_get_api_credits":
        return { credits: await port("transcription").credits() };
      case "reels_transcribe_audio":
        return port("transcription").transcribeAudio(input);
      case "reels_transcribe_episode":
        session.assertWritable();
        return port("transcription").transcribeEpisode(input);
    }
  };
}

// Swift Codable omits nil optionals; expose an explicit terminal cursor in MCP.
function photosSearchPage(value: unknown) {
  const page = value as Record<string, unknown>;
  return { ...page, nextOffset: page.nextOffset ?? null };
}
