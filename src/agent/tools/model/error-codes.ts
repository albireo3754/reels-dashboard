import type { ErrorKind } from "../../../shared/lib/error-kind";

/**
 * What each error code of the app means. A code belongs here only when every place that throws it was read and comes
 * before the call's first write, because the kinds below tell the agent that nothing was applied. One place after a
 * write is enough to leave a code out: it then reads as "unknown", and the agent looks before it repeats the call.
 * tests/unit/cli-error-codes.test.ts lists the codes left out, and fails when the source throws one in neither list.
 */
export const errorCodes = {
  // Calls
  INVALID_INPUT: "invalid", // dispatch, before the tool runs
  REQUEST_TOO_LARGE: "invalid", // the client, before sending
  UNKNOWN_TOOL: "unavailable",
  UNSUPPORTED: "unavailable",
  REQUEST_TIMEOUT: "uncertain",
  CONNECTION_LOST: "uncertain",
  RESPONSE_INVALID: "uncertain",
  CONTEXT_REVISION_REQUIRED: "stale",

  // Cards. The library checks inside the store's update, which writes only what the check returned, and answers from
  // that write. An upload copy reads the card once more at its end, after it has made files, and removes them again.
  CONTENT_NOT_FOUND: "not_found",
  PROJECT_MERGED: "not_found", // the id now belongs to another card
  EDIT_NOT_FOUND: "not_found",
  PITCH_NOT_FOUND: "not_found",
  INVALID_RESOURCE: "invalid",
  DUPLICATE_RESOURCE: "invalid",
  MISSING_RESOURCE: "invalid",
  // A merge is refused before its backup is written. The cards have to change first, not the input.
  INVALID_PROJECT_MERGE: "invalid",
  PROJECT_PUBLICATION_CONFLICT: "unavailable",
  PITCH_MERGE_CONFLICT: "unavailable",
  SOURCE_BOARD_MERGE_CONFLICT: "unavailable",
  OUTBOUND_MERGE_CONFLICT: "unavailable",

  // Editing projects and renders
  EDITOR_PROJECT_NOT_FOUND: "not_found",
  VIDEO_SOURCE: "invalid",
  COVER_SOURCE: "invalid",
  OUTPUT_PATH: "invalid",
  OUTPUT_EXISTS: "exists",
  RENDER_JOB_NOT_FOUND: "not_found",

  // GIF and slow motion write into a temporary folder and rename at the end. A render that fails later is a job state.
  GIF_SOURCE: "invalid",
  GIF_OUTPUT: "invalid",
  GIF_OUTPUT_EXISTS: "exists",
  GIF_RANGE: "invalid",
  GIF_CROP: "invalid",
  SLOWMO_SOURCE: "invalid",
  SLOWMO_OUTPUT: "invalid",
  SLOWMO_OUTPUT_EXISTS: "exists",
  SLOWMO_RANGE: "invalid",
  SLOWMO_NATIVE: "unavailable", // from start only the probe throws
  SLOWMO_JOB: "not_found",

  // iCloud. A download answers with these before its first request or copy; later failures are in the job.
  JOB_NOT_FOUND: "not_found",
  COPY_NOT_FOUND: "not_found",
  OUTSIDE_ICLOUD: "invalid",
  OVERLAPPING_PATHS: "invalid",
  SELECTION_LIMIT: "invalid",
  UNSUPPORTED_ITEM: "invalid",
  NOT_UBIQUITOUS: "invalid",
  COPY_LOCATION: "invalid",
  INSUFFICIENT_SPACE: "unavailable",
  CAPACITY_UNKNOWN: "unavailable",
  SIZE_UNKNOWN: "unavailable",
  DELIVERY_NOT_FOUND: "not_found",
  ICLOUD_DESTINATION: "invalid",
  OUTBOUND_PATH_CHANGED: "invalid",
  OUTBOUND_ALREADY_SET: "invalid",
  OUTBOUND_NOT_CONFIGURED: "unavailable",
  UPLOAD_SOURCE: "invalid",
  UPLOAD_SELECTION: "invalid",
  UPLOAD_COVER_TOO_LARGE: "invalid",

  // Blog comments, forms, schedules
  INVALID_POST_URL: "invalid",
  DUPLICATE: "exists",
  NOT_FOUND: "not_found", // a comment record
  FORM_ID_CONFLICT: "exists",
  ANSWER_CONFLICT: "invalid",
  VOICE_DRAFT_ONLY: "invalid",
  SCHEDULE_NOT_FOUND: "not_found",
  SCHEDULE_KIND_FIXED: "invalid",
  SCHEDULE_ACTION_FIELD: "invalid",
  SCHEDULE_INCOMPLETE: "invalid",
  SCHEDULES_INVALID: "unavailable", // the schedule file cannot be read, so it is not written either

  // Photos. The lower-case codes come from the native helper, which checks before it copies.
  // photos-find is the one call that has rebuilt the date index by the time it finds it stale; repeating it is safe.
  "stale-index-run": "stale",
  "photos-permission-required": "unavailable",
  "editor-asset-not-in-group": "invalid",
  "editor-video-required": "invalid",
  PHOTOS_DAY_NOT_SAVED: "not_found",
  PHOTOS_ASSET_NOT_IN_GROUP: "invalid",
  PHOTOS_GROUP_EMPTY: "invalid",

  // Analysis selection: the record is written after every check.
  CANDIDATE_NOT_FOUND: "not_found",
  GROUP_MEMBER_REQUIRED: "invalid",

  // Insights and transcription
  INSTAGRAM_NOT_CONNECTED: "unavailable",
  INSTAGRAM_MEDIA: "invalid",
  YOUTUBE_NOT_CONNECTED: "unavailable",
  YOUTUBE_TOKEN: "unavailable",
  YOUTUBE_AUTH_EXPIRED: "unavailable",
  YOUTUBE_PERMISSION: "unavailable",
  YOUTUBE_NETWORK: "unavailable",
  YOUTUBE_API: "unavailable",
  YOUTUBE_CHANNEL: "unavailable",
  YOUTUBE_SNAPSHOT: "not_found",
  EPISODE_INPUT: "invalid",

  // The Edits app: only checks made before the first press. Most others can come after one.
  EDITS_UNAVAILABLE: "unavailable",
  EDITS_OUTPUT_EXISTS: "exists",
  EDITS_NOT_TEXT: "invalid",
  EDITS_NOT_VIDEO: "invalid",
  EDITS_NOT_MUSIC: "invalid",
  EDITS_NOT_LIBRARY_RESULT: "invalid",
  EDITS_CLIP_KIND_MISMATCH: "invalid",
  EDITS_SOURCE_AUDIO_DISABLED: "invalid",
  EDITS_SOURCE_RANGE: "invalid",
  EDITS_RANGE_EXPANSION_REQUIRES_UI: "invalid",
} as const satisfies Record<string, ErrorKind>;

type Codes = typeof errorCodes;
/** The codes for an id that names nothing. The CLI says where to find a real one for each of them. */
export type NotFoundCode = { [Code in keyof Codes]: Codes[Code] extends "not_found" ? Code : never }[keyof Codes];

/** The kind of a code: from the table, or from the two families that carry it in their name. */
export function errorKind(code: string): ErrorKind | undefined {
  if (Object.hasOwn(errorCodes, code)) return errorCodes[code as keyof Codes];
  if (/^STALE_/.test(code)) return "stale";
  return /(^|_)BUSY$/.test(code) ? "busy" : undefined;
}
