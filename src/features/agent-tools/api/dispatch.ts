import { instagramReelList } from "../../../shared/instagram-insights";
import type { Dashboard } from "../../../shared/contracts";
import type { EditsToolName } from "../../../shared/edits";
import { inputFormTools } from "../../../shared/input-form-tools";
import { patchProject } from "../../../entities/agent-session";
import { toolDefinitions, type ToolName } from "../model/tools";
import { projectState } from "../../../shared/project-state";
import { dispatchContentTool, progressList } from "./content-dispatch";
import { dispatchPhotosTool } from "./photos-dispatch";
import { NOT_HANDLED, requirePort, type AgentEditorPort, type AgentPorts } from "./ports";

export type { AgentEditorPort, AgentPorts };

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
    const formTool = inputFormTools.find(tool => tool[1] === name);
    if (formTool) {
      if (!ports.forms) throw new Error("UNSUPPORTED");
      return ports.forms.request(formTool[0], input);
    }
    const toolName = name as ToolName;
    const contentResult = await dispatchContentTool(toolName, input, ports);
    if (contentResult !== NOT_HANDLED) return contentResult;
    const photosResult = await dispatchPhotosTool(toolName, input, ports);
    if (photosResult !== NOT_HANDLED) return photosResult;

    switch (toolName) {
      case "reels_get_youtube_metrics":
        return requirePort(ports, "youtubeMetrics").get(input);
      case "reels_refresh_youtube_metrics":
        session.assertWritable();
        return requirePort(ports, "youtubeMetrics").refresh();
      case "reels_set_youtube_watch":
        session.assertWritable();
        return requirePort(ports, "youtubeMetrics").setWatch(input.videos);
      case "reels_get_instagram_insights":
        return requirePort(ports, "instagramInsights").get(input);
      case "reels_refresh_instagram_insights":
        session.assertWritable();
        return requirePort(ports, "instagramInsights").refresh();
      case "reels_set_instagram_topics":
        session.assertWritable();
        return requirePort(ports, "instagramInsights").setTopics(input.topics);
      case "reels_get_cover_preferences":
        return requirePort(ports, "coverPreferences").get();
      case "reels_set_cover_preferences":
        return requirePort(ports, "coverPreferences").set(input);
      case "reels_create_clip_upload_bundle":
        session.assertWritable();
        return requirePort(ports, "clipUpload").create(input);
      case "reels_convert_gif":
        session.assertWritable();
        return requirePort(ports, "gif").convert(input);
      case "reels_start_slowmo":
        session.assertWritable();
        return requirePort(ports, "slowmo").start(input);
      case "reels_get_slowmo_job":
        return requirePort(ports, "slowmo").get(input.jobId);
      case "reels_cancel_slowmo":
        session.assertWritable();
        return requirePort(ports, "slowmo").cancel(input.jobId);
      case "reels_set_project_outbound":
        session.assertWritable();
        return requirePort(ports, "icloud").configure(input);
      case "reels_start_icloud_download": return requirePort(ports, "downloads").start(input);
      case "reels_get_icloud_download_job": return requirePort(ports, "downloads").get(input);
      case "reels_cancel_icloud_download": return requirePort(ports, "downloads").cancel(input.jobId);
      case "reels_cleanup_icloud_download_copy": return requirePort(ports, "downloads").cleanup(input.copyId);
      case "reels_icloud_status":
        return requirePort(ports, "icloud").status(input.paths);
      case "reels_start_icloud_delivery":
        session.assertWritable();
        return requirePort(ports, "icloud").start(input);
      case "reels_get_publish_readiness":
        return requirePort(ports, "icloud").readiness(input);
      case "reels_get_icloud_delivery":
        return requirePort(ports, "icloud").get(input.jobId);
      case "reels_open_input_form":
        return requirePort(ports, "inputForms").open(input);
      case "reels_publish_instagram":
        if (input.dryRun || input.mode === "now") session.assertWritable();
        return requirePort(ports, "publishInstagram")(input);
      case "reels_get_schedules":
        return requirePort(ports, "scheduler").get(input);
      case "reels_set_schedule":
        session.assertWritable();
        return requirePort(ports, "scheduler").set(input);
      case "reels_run_schedule_now":
        session.assertWritable();
        return requirePort(ports, "scheduler").runNow(input);
      case "reels_get_schedule_runs":
        return requirePort(ports, "scheduler").runs(input);
      case "reels_get_analysis_selection":
        return requirePort(ports, "analysisSelection").search(input);
      case "reels_run_analysis_selection":
        return requirePort(ports, "analysisSelection").execute(input);
      case "reels_update_analysis_selection":
        return requirePort(ports, "analysisSelection").update(input);
      case "reels_start_analysis":
        return requirePort(ports, "analysis").start(input);
      case "reels_search_analysis":
        return requirePort(ports, "analysis").search(input);
      case "reels_correct_analysis":
        return requirePort(ports, "analysis").correct(input);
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
      case "reels_get_api_credits":
        return { credits: await requirePort(ports, "transcription").credits() };
      case "reels_transcribe_audio":
        return requirePort(ports, "transcription").transcribeAudio(input);
      case "reels_transcribe_episode":
        session.assertWritable();
        return requirePort(ports, "transcription").transcribeEpisode(input);
    }
  };
}
