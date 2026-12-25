import type { ToolName } from "./tools";

/**
 * What a tool's result carries besides its JSON body. Kept next to the tool definitions so the MCP
 * server and the `reels` CLI read one list of image-returning tools and one set of MCP annotations
 * instead of each writing the tool names down again.
 */
export type ImageResult = {
  /** Result field holding the `data:image/...;base64,` value. */
  field: string;
  /** Fields that also reach the caller as text; without them only an MCP image block is sent. */
  text?: readonly string[];
  /** Returned as an MCP image content block; false keeps it inside the JSON body (CLI `--out` only). */
  mcp?: false;
  /** Rejection text when the field is not a PNG data URL. */
  invalid?: string;
};

export const imageResults: Partial<Record<ToolName, ImageResult>> = {
  reels_edits_screenshot: { field: "image", invalid: "Invalid Edits screenshot" },
  reels_preview_frame: { field: "image", text: ["manifest", "displaySize"], invalid: "Invalid preview image" },
  // A form's question image stays in the JSON body: callers read `dataUrl` there.
  reels_form_media: { field: "dataUrl", mcp: false },
};

/** Tool behaviour a client should see before calling; only real effects belong here. */
export const toolAnnotations: Partial<Record<ToolName, { destructive?: boolean; openWorld?: boolean }>> = {
  reels_start_icloud_download: { openWorld: true },
  reels_cleanup_icloud_download_copy: { destructive: true },
  reels_start_icloud_delivery: { destructive: true, openWorld: true },
  // Replacing or removing records: an empty list or null deletes what was there.
  reels_remove_blog_comment: { destructive: true },
  reels_set_source_board: { destructive: true },
  reels_set_pitches: { destructive: true },
  // Calls outside this Mac: connected accounts, a fetched public page, a signed-in browser.
  reels_refresh_youtube_metrics: { openWorld: true },
  reels_refresh_instagram_insights: { openWorld: true },
  reels_sync_planning: { openWorld: true },
  reels_extract_blog_reference: { openWorld: true },
  reels_run_schedule_now: { openWorld: true },
  reels_publish_instagram: { openWorld: true },
  reels_publish_blog: { openWorld: true },
  reels_transcribe_audio: { openWorld: true },
  reels_transcribe_episode: { openWorld: true },
};

export const imageResultOf = (name: string): ImageResult | undefined =>
  imageResults[name as ToolName];

export const annotationsOf = (name: string): { destructive?: boolean; openWorld?: boolean } =>
  toolAnnotations[name as ToolName] ?? {};
