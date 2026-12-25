import { editsTools } from "../../domain/publishing/edits";
import type { ToolName } from "../../features/agent-tools";

/**
 * Domain groups for `reels tools --group`. A CLI-only filter: the MCP tool
 * definitions stay unchanged, and groups never become command words.
 * The order is the order of `data.groups`.
 */
export const toolGroups = {
  editor: "Editing projects in the app: state, read, open, import and patch.",
  render: "Preview frames, renders, slow-motion copies and the cover signature they use.",
  content:
    "Production dashboard entries, linked edits and publication records.",
  photos: "Read-only Photos search, index and inspect; import copies a video.",
  delivery:
    "iCloud downloads, local copies, outbound delivery, readiness and clip bundles.",
  forms: "Shared input forms: create, read, save, apply and open.",
  analysis: "Image and frame analysis of a project folder.",
  blog: "Naver blog references, comment records and GIF motion clips.",
  planning: "Calendar and Linear snapshots, weekly goals, posting queue (blog and video).",
  edits: "Edits app automation through Dashboard main and its native AX helper.",
  insights: "Private Instagram insights, topic labels and YouTube video metrics.",
  transcription: "Audio/video transcription (OpenAI API, Whisper) and API credit status.",
  scheduler: "Built-in schedules: list, set, run now and run history.",
} as const;
export type ToolGroup = keyof typeof toolGroups;
export const toolGroupIds = Object.keys(toolGroups) as ToolGroup[];

/** Exactly one group per tool; a tool added to toolDefinitions fails the type check until listed here. */
export const toolGroupOf = {
  ...Object.fromEntries(Object.keys(editsTools).map(name => [name, "edits"])) as Record<keyof typeof editsTools, "edits">,
  reels_get_youtube_metrics: "insights",
  reels_refresh_youtube_metrics: "insights",
  reels_set_youtube_watch: "insights",
  reels_get_instagram_insights: "insights",
  reels_refresh_instagram_insights: "insights",
  reels_set_instagram_topics: "insights",
  reels_get_app_state: "editor",
  reels_list_projects: "editor",
  reels_get_project: "editor",
  reels_open_project: "editor",
  reels_import_video: "editor",
  reels_update_project: "editor",
  reels_set_cover_source: "editor",
  reels_list_templates: "editor",
  reels_list_local_media: "editor",

  reels_preview_frame: "render",
  reels_start_render: "render",
  reels_get_render_job: "render",
  reels_cancel_render: "render",
  reels_start_slowmo: "render",
  reels_get_slowmo_job: "render",
  reels_cancel_slowmo: "render",
  reels_get_cover_preferences: "render",
  reels_set_cover_preferences: "render",

  reels_get_content: "content",
  reels_upsert_content: "content",
  reels_set_publication: "content",
  reels_get_topic_board: "content",
  reels_get_source_board: "content",
  reels_set_source_board: "content",
  reels_set_pitches: "content",
  reels_decide_pitch: "content",
  reels_merge_projects: "content",
  reels_link_project_edit: "content",
  reels_scan_orphan_edits: "content",
  reels_list_project_edits: "content",

  reels_photos_status: "photos",
  reels_photos_find: "photos",
  reels_photos_search: "photos",
  reels_photos_search_page: "photos",
  reels_photos_index: "photos",
  reels_photos_groups: "photos",
  reels_photos_group: "photos",
  reels_photos_inspect: "photos",
  reels_photos_catalog: "photos",
  reels_photos_catalog_select: "photos",
  reels_photos_catalog_verify: "photos",
  reels_get_photos_sync: "photos",
  reels_import_photos_video: "photos",
  reels_import_photos_bundle: "photos",

  reels_set_project_outbound: "delivery",
  reels_start_icloud_download: "delivery",
  reels_get_icloud_download_job: "delivery",
  reels_cancel_icloud_download: "delivery",
  reels_cleanup_icloud_download_copy: "delivery",
  reels_icloud_status: "delivery",
  reels_start_icloud_delivery: "delivery",
  reels_get_icloud_delivery: "delivery",
  reels_get_publish_readiness: "delivery",
  reels_create_clip_upload_bundle: "delivery",

  reels_forms_list: "forms",
  reels_form_create: "forms",
  reels_form_get: "forms",
  reels_form_wait: "forms",
  reels_form_save: "forms",
  reels_form_results: "forms",
  reels_form_artifact: "forms",
  reels_form_media: "forms",
  reels_form_apply: "forms",
  reels_form_open: "forms",
  reels_form_sync: "forms",
  reels_open_input_form: "forms",

  reels_get_analysis_selection: "analysis",
  reels_run_analysis_selection: "analysis",
  reels_update_analysis_selection: "analysis",
  reels_start_analysis: "analysis",
  reels_search_analysis: "analysis",
  reels_correct_analysis: "analysis",

  reels_publish_instagram: "edits",
  reels_publish_blog: "blog",
  reels_extract_blog_reference: "blog",
  reels_list_blog_references: "blog",
  reels_link_blog_reference: "blog",
  reels_unlink_blog_reference: "blog",
  reels_list_blog_comments: "blog",
  reels_create_blog_comment: "blog",
  reels_update_blog_comment: "blog",
  reels_remove_blog_comment: "blog",
  reels_convert_gif: "blog",

  reels_get_planning: "planning",
  reels_sync_planning: "planning",
  reels_get_weekly_goals: "planning",

  reels_get_schedules: "scheduler",
  reels_set_schedule: "scheduler",
  reels_run_schedule_now: "scheduler",
  reels_get_schedule_runs: "scheduler",

  reels_get_api_credits: "transcription",
  reels_transcribe_audio: "transcription",
  reels_transcribe_episode: "transcription",
} as const satisfies Record<ToolName, ToolGroup>;
