import type { ToolName } from "../model/tools";
import { topicBoard, topicGaps } from "../../../shared/topic-pitch";
import { finishedBlogRuns, weeklyGoalsView } from "../../../shared/weekly-goals";
import { finishedBlogProjects, projectProgress } from "../../../shared/project-progress";
import { NOT_HANDLED, requirePort, type AgentPorts } from "./ports";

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
export async function progressList(ports: Pick<AgentPorts, "runRecords">) {
  return [...projectProgress((await ports.runRecords?.()) ?? []).values()];
}

export async function dispatchContentTool(
  name: ToolName,
  input: any,
  ports: AgentPorts,
): Promise<unknown> {
  const { editor, session } = ports;
  switch (name) {
    case "reels_get_planning":
      return requirePort(ports, "planning").get();
    case "reels_sync_planning":
      return requirePort(ports, "planning").update(input);
    case "reels_get_weekly_goals":
      return weeklyGoalsView(await requirePort(ports, "planning").get(), (await ports.dashboard()).projects, new Date(), await queueSignals(ports));
    case "reels_publish_blog": {
      const blog = requirePort(ports, "blog");
      if (!blog.publish) throw new Error("UNSUPPORTED");
      return blog.publish(input);
    }
    case "reels_extract_blog_reference":
      return requirePort(ports, "blog").extract(input);
    case "reels_list_blog_references":
      return requirePort(ports, "blog").results();
    case "reels_link_blog_reference":
      return requirePort(ports, "blog").link(input.directory);
    case "reels_unlink_blog_reference":
      return requirePort(ports, "blog").unlink(input.id);
    case "reels_list_blog_comments":
      return requirePort(ports, "blogComments").list(input);
    case "reels_create_blog_comment":
      return requirePort(ports, "blogComments").create(input);
    case "reels_update_blog_comment":
      return requirePort(ports, "blogComments").update(input);
    case "reels_remove_blog_comment":
      return requirePort(ports, "blogComments").remove(input);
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
    default:
      return NOT_HANDLED;
  }
}
