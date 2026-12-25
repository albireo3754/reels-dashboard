import { analysisGroup } from "../groups/analysis";
import { blogGroup } from "../groups/blog";
import { contentGroup } from "../groups/content";
import { deliveryGroup } from "../groups/delivery";
import { editorGroup } from "../groups/editor";
import { editsGroup } from "../groups/edits";
import { formsGroup } from "../groups/forms";
import { insightsGroup } from "../groups/insights";
import { photosGroup } from "../groups/photos";
import { planningGroup } from "../groups/planning";
import { renderGroup } from "../groups/render";
import { schedulerGroup } from "../groups/scheduler";
import { transcriptionGroup } from "../groups/transcription";
import type { ToolLock, ToolRecord } from "./tool";

/** Operating rules shared by the MCP server and the `reels` CLI. */
export const agentGuidance =
  "Use get_app_state first, then get_project before editing. Respect unsaved UI changes and updatedAt revisions. Keep place guide, captions and cover independent. Preview the requested frame and inspect the actual image. Render jobs must reach terminal state before claiming completion. Do not retry uncertain writes automatically. Each project has one saved iCloud outbound folder. Delivery updates its managed files and keeps prior versions locally; do not create folders per version. Local copy is not upload completion. Photos originals stay untouched by default: Photos tools only read, and imports copy the original into app storage. Saved Photos capture lists (photos_catalog) keep reviewed dates and included/excluded choices across restarts; re-index a saved date before relying on its list for an export or move, because the current run is the only proof the assets still exist. Built-in audio/video transcription is available via reels_transcribe_audio (OpenAI gpt-transcribe API) and reels_transcribe_episode (local mlx_whisper + aligned OpenAI gpt-transcribe attached to a YouTube episode card); they need only the official OpenAI API key (no launch switch); reels_get_api_credits shows key readiness. Blog publication requests use the desktop editor or the private publish-blog CLI command to open Herdr. Photos deletion, moving originals and arbitrary shell execution are unavailable through these tools. Content prose stays in the content workspace.";

/** Every tool by domain group, in the order `reels tools` lists the groups. */
export const toolGroups = {
  editor: editorGroup,
  render: renderGroup,
  content: contentGroup,
  photos: photosGroup,
  delivery: deliveryGroup,
  forms: formsGroup,
  analysis: analysisGroup,
  blog: blogGroup,
  planning: planningGroup,
  edits: editsGroup,
  insights: insightsGroup,
  transcription: transcriptionGroup,
  scheduler: schedulerGroup,
};
export type ToolGroup = keyof typeof toolGroups;

const records = {
  ...editorGroup.tools,
  ...renderGroup.tools,
  ...contentGroup.tools,
  ...photosGroup.tools,
  ...deliveryGroup.tools,
  ...formsGroup.tools,
  ...analysisGroup.tools,
  ...blogGroup.tools,
  ...planningGroup.tools,
  ...editsGroup.tools,
  ...insightsGroup.tools,
  ...transcriptionGroup.tools,
  ...schedulerGroup.tools,
};
export type ToolName = keyof typeof records;

/** The order MCP clients and `reels tools` already know. A new tool needs no line: it follows these. */
const listedOrder: readonly ToolName[] = [
  "reels_edits_status", "reels_edits_ax_tree", "reels_edits_ax_find", "reels_edits_ax_press",
  "reels_edits_ax_set_value", "reels_edits_menu", "reels_edits_screenshot", "reels_edits_open_project",
  "reels_edits_import_media", "reels_edits_clip_list", "reels_edits_clip_trim", "reels_edits_clip_mute",
  "reels_edits_text_add", "reels_edits_text_set", "reels_edits_audio_search", "reels_edits_audio_add",
  "reels_edits_audio_volume", "reels_edits_audio_segment", "reels_edits_export", "reels_get_youtube_metrics",
  "reels_refresh_youtube_metrics", "reels_set_youtube_watch", "reels_get_instagram_insights",
  "reels_refresh_instagram_insights", "reels_set_instagram_topics", "reels_get_planning", "reels_get_weekly_goals",
  "reels_sync_planning", "reels_get_cover_preferences", "reels_set_cover_preferences",
  "reels_create_clip_upload_bundle", "reels_convert_gif", "reels_start_slowmo", "reels_get_slowmo_job",
  "reels_cancel_slowmo", "reels_set_project_outbound", "reels_start_icloud_download", "reels_get_icloud_download_job",
  "reels_cancel_icloud_download", "reels_cleanup_icloud_download_copy", "reels_icloud_status",
  "reels_start_icloud_delivery", "reels_get_publish_readiness", "reels_get_icloud_delivery", "reels_form_wait",
  "reels_form_artifact", "reels_forms_list", "reels_form_create", "reels_form_get", "reels_form_save",
  "reels_form_results", "reels_form_media", "reels_form_apply", "reels_form_open", "reels_form_sync",
  "reels_open_input_form", "reels_get_analysis_selection", "reels_run_analysis_selection",
  "reels_update_analysis_selection", "reels_start_analysis", "reels_search_analysis", "reels_correct_analysis",
  "reels_publish_instagram", "reels_publish_blog", "reels_extract_blog_reference", "reels_list_blog_references",
  "reels_link_blog_reference", "reels_unlink_blog_reference", "reels_list_blog_comments", "reels_create_blog_comment",
  "reels_update_blog_comment", "reels_remove_blog_comment", "reels_get_schedules", "reels_set_schedule",
  "reels_run_schedule_now", "reels_get_schedule_runs", "reels_merge_projects", "reels_link_project_edit",
  "reels_scan_orphan_edits", "reels_list_project_edits", "reels_get_content", "reels_upsert_content",
  "reels_set_publication", "reels_get_topic_board", "reels_get_source_board", "reels_set_source_board",
  "reels_set_pitches", "reels_decide_pitch", "reels_list_local_media", "reels_get_app_state", "reels_list_projects",
  "reels_get_project", "reels_open_project", "reels_import_video", "reels_update_project", "reels_set_cover_source",
  "reels_preview_frame", "reels_start_render", "reels_get_render_job", "reels_cancel_render", "reels_list_templates",
  "reels_photos_status", "reels_photos_find", "reels_photos_search", "reels_photos_search_page", "reels_photos_index",
  "reels_photos_groups", "reels_photos_group", "reels_photos_inspect", "reels_photos_catalog",
  "reels_photos_catalog_select", "reels_photos_catalog_verify", "reels_get_photos_sync", "reels_import_photos_bundle",
  "reels_import_photos_video", "reels_get_api_credits", "reels_transcribe_audio", "reels_transcribe_episode",
];

/** The single definition of each tool. The MCP server, the CLI and the dispatch only read it. */
export const toolDefinitions = Object.fromEntries(
  [...new Set([...listedOrder, ...(Object.keys(records) as ToolName[])])].map((name) => [name, records[name]]),
) as typeof records;

/** The record of a name that may not be a tool. */
export const toolRecord = (name: string): ToolRecord<any> | undefined =>
  Object.hasOwn(toolDefinitions, name) ? toolDefinitions[name as ToolName] : undefined;

/** Lock key of each tool that queues, for `toolLockKey` in middleware. */
export const toolLocks: Readonly<Record<string, ToolLock>> = Object.fromEntries(
  Object.entries<ToolRecord<any>>(toolDefinitions).flatMap(([name, { lock }]) => (lock ? [[name, lock]] : [])),
);
