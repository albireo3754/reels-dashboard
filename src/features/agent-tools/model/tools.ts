import { photosFindInput } from "../../../domain/photos/photos-find";
import { photoReviewStates } from "../../../domain/photos/photos-catalog";
import { getPhotosSyncInput } from "../../../domain/photos/photos-sync";
import { selectionQuery, selectionExecute, selectionUpdate } from "../../../domain/analysis/analysis-selection";
import { editsTools } from "../../../domain/publishing/edits";
import { clipUploadInput, coverPreferencesSchema } from "../../../domain/publishing/clip-upload";
import { gifConvertInput } from "../../../domain/editing/gif-convert";
import { slowmoJobInput, slowmoStartInput } from "../../../domain/editing/slowmo";
import { planningUpdateSchema } from "../../../domain/planning/planning";
import { instagramTopicsInput } from "../../../domain/insights/instagram-insights";
import { youtubeGetInput, youtubeWatchInput } from "../../../domain/insights/youtube-metrics";
import {inputFormTools} from "../../../shared/input-form-tools";
import {formIdInput} from "../../../domain/workflow/input-forms";
import { analysisStart, analysisQuery, analysisCorrection } from "../../../domain/analysis/media-analysis";
import { dashboardRevision, mergeProjectsSchema, linkEditSchema } from "../../../domain/content/production-project";
import { z } from "zod";
import { absolutePathSchema } from "../../../shared/lib/path-schema";
import { downloadStartInput, downloadIdInput, downloadGetInput, downloadCleanupInput } from "../../../domain/publishing/icloud-download";
import { configureOutboundInput, icloudDeliveryInput, icloudStatusInput } from "../../../domain/publishing/icloud-delivery";
import { publishReadinessInput } from "../../../domain/publishing/publish-readiness";
import { blogExtractInput } from "../../../domain/blog/blog-restore";
import { instagramPublishInput } from "../../../domain/publishing/instagram-publish";
import { blogPublishCliInput } from "../../../domain/blog/blog-publication";
import { blogCommentCreate, blogCommentDelete, blogCommentList, blogCommentUpdate } from "../../../domain/blog/blog-comments";
import {
  contentInputSchema,
  localPathSchema,
  setPublicationSchema,
} from "../../../domain/content/local-resources";
import { getSourceBoardSchema, setSourceBoardSchema } from "../../../domain/content/source-board";
import { decidePitchSchema, setPitchesSchema } from "../../../domain/content/topic-pitch";
import { settingsPatchSchema } from "../../../domain/editing/agent-session";
import { getScheduleRunsInput, getSchedulesInput, runScheduleNowInput, setScheduleInput } from "../../../domain/scheduler/scheduler";
import { transcribeAudioInput, transcribeEpisodeInput } from "../../../domain/transcription/transcription";

/** Operating rules shared by the MCP server and the `reels` CLI. */
export const agentGuidance =
  "Use get_app_state first, then get_project before editing. Respect unsaved UI changes and updatedAt revisions. Keep place guide, captions and cover independent. Preview the requested frame and inspect the actual image. Render jobs must reach terminal state before claiming completion. Do not retry uncertain writes automatically. Each project has one saved iCloud outbound folder. Delivery updates its managed files and keeps prior versions locally; do not create folders per version. Local copy is not upload completion. Photos originals stay untouched by default: Photos tools only read, and imports copy the original into app storage. Saved Photos capture lists (photos_catalog) keep reviewed dates and included/excluded choices across restarts; re-index a saved date before relying on its list for an export or move, because the current run is the only proof the assets still exist. Built-in audio/video transcription is available via reels_transcribe_audio (OpenAI gpt-transcribe API) and reels_transcribe_episode (local mlx_whisper + aligned OpenAI gpt-transcribe attached to a YouTube episode card); they need only the official OpenAI API key (no launch switch); reels_get_api_credits shows key readiness. Blog publication requests use the desktop editor or the private publish-blog CLI command to open Herdr. Photos deletion, moving originals and arbitrary shell execution are unavailable through these tools. Content prose stays in the content workspace.";

const id = z.string().uuid();
const revision = z
  .string()
  .datetime()
  .describe("updatedAt returned by get_project; stale revisions are rejected.");
const absolutePath = absolutePathSchema();
const nativeID = z
  .string()
  .min(1)
  .max(500)
  .refine((v) => !v.includes("\0"));
const formDefinitions = Object.fromEntries(inputFormTools.map(([_action,name,input,description,readOnly])=>[name,{input,description,readOnly}])) as Record<typeof inputFormTools[number][1], {input:typeof inputFormTools[number][2];description:string;readOnly:boolean}>;
export const toolDefinitions = {
  ...editsTools,
  reels_get_youtube_metrics: {
    description: "Read the stored YouTube record: connected channel, watched episodes, and per video title, privacy, publish time, duration, views, likes and comments as of collectedAt. No network request; pass a snapshotId from history for an older record. Null means not provided or not public, never zero. Retention and other Analytics values are not collected.",
    input: youtubeGetInput, readOnly: true,
  },
  reels_refresh_youtube_metrics: {
    description: "Read the connected channel's newest 50 uploads and watched videos from the YouTube Data API (GET only) and store them. Needs the desktop's configured credential file. Does not change anything on YouTube; a failure keeps the previous record.",
    input: z.strictObject({}), readOnly: false,
  },
  reels_set_youtube_watch: {
    description: "Replace the list of episodes kept on screen, e.g. [{label:\"EP05\",videoId:null}] before upload. videoId is the 11-character YouTube ID.",
    input: z.strictObject({ videos: youtubeWatchInput }), readOnly: false,
  },
  reels_get_instagram_insights: {
    description: "Read private Instagram connection status, latest or selected snapshot, history and topic labels. Never returns tokens or credential paths; does not call Instagram. No insights enter shared snapshots.",
    input: z.strictObject({ snapshotId: z.string().uuid().optional() }), readOnly: true,
  },
  reels_refresh_instagram_insights: {
    description: "Start reading the connected owner's Instagram profile and latest 100 media insights using the desktop's configured token file. Returns immediately; poll get_instagram_insights until busy=false and inspect lastError. Saves a private snapshot only on completion; authentication/rate limits preserve the last success. No OAuth, publishing or scheduling. Never retry an uncertain start.",
    input: z.strictObject({}), readOnly: false,
  },
  reels_set_instagram_topics: {
    description: "Update topic labels for media in the current owner's latest Instagram snapshot. Partial merge, empty string clears a label. Does not modify posts, production projects or raw metric history.",
    input: z.strictObject({ topics: instagramTopicsInput }), readOnly: false,
  },
  reels_get_planning: {
    description: "Read the private calendar/Linear import snapshot and revision. This does not query providers. No credentials or private planning data enter shared snapshots.",
    input: z.strictObject({}), readOnly: true,
  },
  reels_get_weekly_goals: {
    description: "Read this week's and next week's posting goal per channel (blog, Naver Clip, Reels, Shorts: published, booked, remaining, candidates in work order) and the two-week posting queue for every goal channel, blog included (booked/cap = 2x weekly target, open slots, suggested days for reviewed blog drafts and finished videos, bookings past 14 days). Read-only: it never books or posts; after booking on the channel, record the project's publication as scheduled.",
    input: z.strictObject({}), readOnly: true,
  },
  reels_sync_planning: {
    description: "Import confirmed Google Calendar events or Linear issues after querying connected providers, or change weekly goal settings: weeklyTargets per channel and weekStartsOn (first day of the goal week, 0 = Sunday … 6 = Saturday; omitted keeps it). Use get_planning.updatedAt. Each supplied provider replaces its complete bounded snapshot; omitted provider is preserved. Report source syncedAt and window honestly. Does not create/update external events, issues or social posts.",
    input: planningUpdateSchema, readOnly: false,
  },
  reels_get_cover_preferences: {
    description: "Read this app profile's local cover signature. Defaults to the public placeholder; never shared in dashboard snapshots.",
    input: z.strictObject({}), readOnly: true,
  },
  reels_set_cover_preferences: {
    description: "Save the local cover signature for subsequent rosy-auto/rosy-large previews and renders. Existing images and explicit rosy-follow signatures are unchanged.",
    input: coverPreferencesSchema, readOnly: false,
  },
  reels_create_clip_upload_bundle: {
    description: "Create temporary ASCII upload copies: video, JPEG cover, exact UTF-8 description and receipt, all with paths/bytes/SHA-256. Current outbound wins; otherwise latest recorded export or unique registered output. Ambiguity requires explicit videoPath/coverPath. Use get_content revision. No originals, outbound files, or dashboard state are changed; no upload. Remove the temporary folder after use; OS may also clear it.",
    input: clipUploadInput, readOnly: false,
  },
  reels_convert_gif: {
    description: "Convert a video file into a silent, endlessly looping GIF for blog motion clips. Default: whole length, width 480, 15 fps, bayer dither; start/end select a range (max 60 s). crop {x,y,width,height} keeps part of the displayed (rotated) frame as 0-1 fractions, e.g. drop the top 15% = {x:0, y:0.15, width:1, height:0.85}; width/fps/maxBytes apply to the cropped area and cropping stays on the VideoToolbox route. Removes audio and all metadata (including location), applies display rotation and tone-maps HDR/HLG to SDR. VideoToolbox (GPU) decode/rotate/tone-map/scale with CPU fallback; palette and GIF encoding on CPU. Returns outputPath, bytes, width, height, fps, frames, duration, elapsedMs, accel, crop (with source pixels) and warnings. Over 20 MB warns (Naver limit unverified); maxBytes lowers fps then width automatically. Source is never changed; existing outputs need overwrite. Not registered to any project.",
    input: gifConvertInput, readOnly: false,
  },
  reels_start_slowmo: {
    description: "Make a smooth slow-motion copy of a video file: GPU optical-flow frame interpolation (Apple Vision flow + Metal warp/blend) draws the in-between frames so a 30 fps clip slowed to 0.5x stays smooth instead of repeating frames. Default speed 0.5, output fps = source rate rounded (at most 60); start/end pick the source range (max 60 s of source, 600 s of result). Hardware encoding only: SDR -> H.264, HDR (HLG/PQ) stays HDR as HEVC Main10 (Dolby Vision metadata is not kept). Display rotation is kept; audio is removed. Returns a job ID at once; poll reels_get_slowmo_job until succeeded/failed/cancelled (result has outputPath, bytes, frames, interpolatedFrames, elapsedMs, warnings). Fast motion across the frame, objects crossing each other and scene cuts can show warping; check the result. Source is never changed; existing outputs need overwrite. Not registered to any project.",
    input: slowmoStartInput, readOnly: false,
  },
  reels_get_slowmo_job: {
    description: "Read a slow-motion job: state, percent, result or error. A running job is not completion. Jobs are kept in memory until the app quits.",
    input: slowmoJobInput, readOnly: true,
  },
  reels_cancel_slowmo: {
    description: "Cancel a slow-motion job and wait for the native process to stop. The partial output is removed; the source is untouched.",
    input: slowmoJobInput, readOnly: false,
  },
  reels_set_project_outbound: {
    description: "Bind one persistent iCloud outbound directory to a project using get_content's revision. Repeated deliveries reuse this directory. Existing linked files can be adopted; unrelated files are not managed. A different directory is rejected once bound.",
    input: configureOutboundInput, readOnly: false,
  },
  reels_start_icloud_download: {
    description: "Download explicitly selected iCloud Drive files or folders on this Mac. Preflights disk space. recursive includes subfolders; localCopy optionally creates a managed analysis copy. Poll get_icloud_download_job.",
    input: downloadStartInput, readOnly: false,
  },
  reels_get_icloud_download_job: {
    description: "Read a paged Drive download job, per-file hydration, copy progress and failures.",
    input: downloadGetInput, readOnly: true,
  },
  reels_cancel_icloud_download: {
    description: "Stop the app's download requests, observation and local copying. macOS may finish requests already submitted.",
    input: downloadIdInput, readOnly: false,
  },
  reels_cleanup_icloud_download_copy: {
    description: "Remove a registered local analysis copy by copyId after checking ownership. Discover IDs with get_app_state.",
    input: downloadCleanupInput, readOnly: false,
  },
  reels_icloud_status: {
    description: "Read native iCloud upload states for explicit files inside the configured delivery root. Reuses PhotosIndex verification; no copies, Photos permission request, deletion, or waiting. completed means every file is uploaded, not uploading and error-free. Local download currency is reported separately.",
    input: icloudStatusInput, readOnly: true,
  },
  reels_start_icloud_delivery: {
    description: "Publish registered files into the project's saved outbound folder; never choose a version-specific folder. files is the complete current output set with stable names. Replaces managed files and archives prior versions locally; unrelated collisions are rejected. Read get_content for revision, then poll get_icloud_delivery. No Photos deletion or social publishing.",
    input: icloudDeliveryInput, readOnly: false,
  },
  reels_get_publish_readiness: {
    description: "Check whether a project can be posted to Instagram from the phone now: its saved iCloud outbound folder must hold final video, cover and post text (caption·pinned comment·reply) at the delivered sizes, all uploaded to iCloud. States: published, ready, uploading, upload-failed, changed, incomplete, not-delivered. Read-only; no copies, hashing, waiting or posting.",
    input: publishReadinessInput, readOnly: true,
  },
  reels_get_icloud_delivery: {
    description: "Read a delivery job; after copying, refresh its native iCloud upload state once. Jobs last for this app instance; receipt and output files persist. After reconnect use the same job ID, never blindly repeat start. No blocking upload wait.",
    input: z.strictObject({ jobId: z.string().uuid() }), readOnly: true,
  },
  ...formDefinitions,
  reels_open_input_form: {description:"Open or focus the shared input form/result window in the Dashboard. Requires a form created by the common forms service; does not start a workflow or edit answers.",input:formIdInput,readOnly:false},
  reels_get_analysis_selection: { description: "Read independent candidate, group/representative and actual-use records.", input: selectionQuery, readOnly: true },
  reels_run_analysis_selection: { description: "Collect conservative usability candidates from analysis, group perceptually similar sample images and select representatives with recorded reasons. Separate from paid analysis. Revision protected.", input: selectionExecute, readOnly: false },
  reels_update_analysis_selection: { description: "Record human usability, representative choice or actual content/edit usage. Nothing is deleted or hidden.", input: selectionUpdate, readOnly: false },
  reels_start_analysis: {
    description:
      "Analyze a linked project folder with the selected image analyzer. Sends sampled images to the provider using existing CLI login. Async: query analysis for progress; never automatically retry uncertain starts. Photos and three video stills per source, no motion/audio claims. batchImages (default 5, max 10) frames go to the model per call. model/reasoning pick the Codex model per run. isolated: true makes a comparison run (e.g. a new model on the same cuts): always calls the model, records results and usage in runs/results with isolated: true, but they never replace effective results, search matches, selection or reuse, and a supplied context is used for that run only (no expectedRevision needed, saved context unchanged).",
    input: analysisStart,
    readOnly: false,
  },
  reels_search_analysis: {
    description:
      "Search project image/frame descriptions, tags, OCR and human corrections; includes run progress/errors and source timestamps.",
    input: analysisQuery,
    readOnly: true,
  },
  reels_correct_analysis: {
    description:
      "Preserve a human correction separately from model results, with revision protection.",
    input: analysisCorrection,
    readOnly: false,
  },

  reels_publish_instagram: {
    description: "Publish one reviewed Edits project through the local Mac UI. check validates inputs and permissions; --dry-run exports and fills the actual share window, returning its screenshot without publishing; now exports and shares once to Everyone; status only checks the receipt. Use now only for an explicitly authorized publication. If pending, use status.",
    input: instagramPublishInput,
    readOnly: false,
    cliOnly: true,
  },
  reels_publish_blog: {
    description: "Start a Herdr task to publish one project's saved manuscript on Naver through Aside. Use only with explicit authorization for the selected project and mode. Set mode now for immediate publication or scheduled with scheduledAt in Korean time (+09:00). An overdue existing booking only triggers verification. The response identifies the Herdr task. Read the task's verified result before claiming publication or booking, and do not retry an uncertain launch.",
    input: blogPublishCliInput,
    readOnly: false,
    cliOnly: true,
  },
  reels_extract_blog_reference: {
    description:
      "Extract a Naver blog post (SmartEditor ONE) into a local reference folder: DOM block order, nested computed styles, partial text formatting, original text, photo groups/geometry and real anchors. Photos are stored as original CDN URLs only (no files). Validates block/character/image/anchor consistency, cross-checks component counts with the mobile page, writes reference-structures/templates/restore-report and a restore viewer, registers the folder in the Blog tab results, then re-renders it and compares each block height with the original. One extraction at a time; takes ~10-60s. Does not publish, comment or log in.",
    input: blogExtractInput,
    readOnly: false,
  },
  reels_list_blog_references: {
    description: "List registered blog reference result folders (authors, block counts, preview availability, read errors such as a moved folder).",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_link_blog_reference: {
    description: "Register an existing result folder containing reference-structures.json/.md (e.g. after the folder was moved). Idempotent. The Blog tab list refreshes automatically.",
    input: z.strictObject({ directory: absolutePath }),
    readOnly: false,
  },
  reels_unlink_blog_reference: {
    description: "Remove a registered result folder from the Blog tab list by id (from reels_list_blog_references). Files are not deleted.",
    input: z.strictObject({ id: z.string().regex(/^[a-f0-9]{64}$/) }),
    readOnly: false,
  },
  reels_list_blog_comments: {
    description: "List comments recorded for other Naver blog posts (newest first): post, the blogger's reciprocity promise, status draft/posted/reciprocated/no_reply/neighbor, the comment text and offered drafts. Filter by blogId, postUrl, status or text query. Use it to check earlier comments before drafting a new one.",
    input: blogCommentList,
    readOnly: true,
  },
  reels_create_blog_comment: {
    description: "Record a comment for one Naver blog post (status defaults to draft). The URL is normalized to https://m.blog.naver.com/<blogId>/<logNo>; a post that already has a record is rejected with DUPLICATE. Only stores the record; it never posts, likes or follows on Naver.",
    input: blogCommentCreate,
    readOnly: false,
  },
  reels_update_blog_comment: {
    description: "Change a recorded comment (status, posted text, drafts, note, postedAt) with updatedAt revision protection. Stores only; never posts to Naver.",
    input: blogCommentUpdate,
    readOnly: false,
  },
  reels_remove_blog_comment: {
    description: "Delete one recorded comment by id with updatedAt revision protection. Does not touch the comment on Naver.",
    input: blogCommentDelete,
    readOnly: false,
  },
  reels_get_schedules: {
    description: "Read built-in schedules of the desktop app (definition, next run time, catch-up cursor, runs started today, last run and pending/running runs). Read-only; the app must be running.",
    input: getSchedulesInput,
    readOnly: true,
  },
  reels_set_schedule: {
    description: "Create or change one built-in schedule by id: name, enabled (false pauses, true resumes and clears pausedReason), cron trigger, catch-up window, limits and the aside action (skill, hostProfile, model, params). A new aside schedule needs action.skill. action.kind 'photos-sync' instead copies recent Photos into app storage daily (docs/photos-sync.md; optional action.since; defaults 20 4 * * *, catch-up 1440 min, timeout 120 min). Aside fields default to 10 18 * * * Asia/Seoul, catch-up 300 min, timeout 45 min. How often it runs is the cron expression alone (limits.maxRunsPerDay is accepted but ignored). A changed trigger restarts catch-up from now. There is no delete; pause instead. The aside executable is never configurable.",
    input: setScheduleInput,
    readOnly: false,
  },
  reels_run_schedule_now: {
    description: "Queue one manual run of a schedule and tick the scheduler now. There is no daily limit: every request queues a run, so call it only when the user asked for that run. When the schedule's pausedReason starts with blocked: (captcha, restricted, ...), do not run it manually until the cause is fixed. While another run of the schedule is running the queued run ends skipped/already-running. Returns runId; poll reels_get_schedule_runs for the verdict. An aside run acts on the browser profile signed in to the site; never retry an uncertain start.",
    input: runScheduleNowInput,
    readOnly: false,
  },
  reels_get_schedule_runs: {
    description: "Read schedule run history, newest first: trigger (cron/catchup/manual), status (pending/running/ok/partial/failed/blocked/missed/skipped/interrupted), reason code, Aside session id, exit code, the parsed result summary and the run folder with handoff.md and stdout.log. Read-only.",
    input: getScheduleRunsInput,
    readOnly: true,
  },
  reels_merge_projects: {
    description: "Merge explicit source dashboard cards into one target production project. Preserves files and edit bindings, creates a full pre-merge backup, and rejects stale revisions. Target title, stage, date and sharing win; differing publication URLs are rejected.",
    input: mergeProjectsSchema,
    readOnly: false,
  },
  reels_link_project_edit: {
    description: "Attach an existing saved video or card-news edit to a production project so future outputs stay on that card. Rejects another owner; merge its card first.",
    input: linkEditSchema,
    readOnly: false,
  },
  reels_scan_orphan_edits: {
    description: "Read-only scan for dashboard cards the video editor created on its own (title still the footage file name, not published) with candidate owner projects: folderMatch (same folder or Naver Clip shoot folder) and documentMention (a linked document names the footage). suggestedTargetId only when exactly one candidate has both. Merging is a separate reels_merge_projects call.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_list_project_edits: {
    description: "List saved video/card-news edits and their owning dashboard project IDs.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_get_content: {
    description:
      "Read a production content entry, current dashboard revision and availability of linked local resources. Does not create an edit or read media contents.",
    input: z.strictObject({ projectId: z.string().min(1).max(160) }),
    readOnly: true,
  },
  reels_upsert_content: {
    description:
      "Register or update one production entry by stable ID and current dashboard updatedAt. Resources are an explicit full replacement; omitted content fields are not accepted. Links existing media/folders/documents without copies, proxies, rendering or publication. New entries are private; existing sharing is preserved. priority is the user's working order (1 first; omit to keep, null to clear); it orders work and never marks anything done. Read list_projects and get_content before updating.",
    input: z.strictObject({
      content: contentInputSchema,
      expectedUpdatedAt: dashboardRevision,
    }),
    readOnly: false,
  },
  reels_set_publication: {
    description:
      "Record where one content entry is posted: set a single channel (instagram, naver-clip, blog or youtube) to planned, draft (saved on the channel but not public, e.g. a Naver blog 임시저장), scheduled (a publish time is booked; pass scheduledAt with its offset — it stays scheduled after that time until the live post is confirmed) or published with its link and the day it went live, or `none` to drop the channel. For youtube pass format `shorts` or `long` (omitted keeps the stored one; unmarked means long-form); only Shorts count toward the weekly Shorts goal. Other fields, resources and channels are untouched, so no full upsert is needed. When every targeted channel is published the entry's stage becomes published; it is never moved back. Register the channels still to come as planned first, otherwise a single live channel completes the entry. This records state only and does not post, upload or verify anything. Confirm the live post before recording published; a saved draft is draft, never published.",
    input: setPublicationSchema,
    readOnly: false,
  },
  reels_get_topic_board: {
    description:
      "Read the topic-selection board: pitches for what to make next (a proven hook crossed with footage we have), picked first, then by readiness (ready, needs_edit, needs_user, hold) and rank, plus how many posts each pitched channel still needs this/next week. Dropped pitches are only counted. Read-only.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_get_source_board: {
    description: "Read one content card's source board and current dashboard revision. An absent board is null.",
    input: getSourceBoardSchema, readOnly: true,
  },
  reels_set_source_board: {
    description: "Replace one card's ranked source board, or pass board: null to remove it. Use updatedAt from get_source_board as expectedUpdatedAt. The board is mirrored to mobile.",
    input: setSourceBoardSchema, readOnly: false,
  },
  reels_set_pitches: {
    description:
      "Replace one content entry's topic pitches (max 8; an empty list removes them). Each pitch: id, channel, title, hookFamily, coverHooks (two lines split by ' / ', first is the recommendation), optional captionHead, basedOn (earlier posts and the observation that made the hook worth borrowing), source (the footage and its state), optional hypothesis, effort S/M/L, readiness, asks (questions only the user can answer — research facts instead of asking), optional rank, decision, updatedAt. No local paths or credentials: the board is mirrored to the owner's mobile briefing. Script and caption prose stay in the content workspace. A new idea needs its own entry first (upsert_content, stage idea). Use dashboard.updatedAt as expectedUpdatedAt.",
    input: setPitchesSchema,
    readOnly: false,
  },
  reels_decide_pitch: {
    description:
      "Record the user's decision on one pitch: picked (chosen to make), dropped (kept for the record, off the board) or proposed (undo). Stage, channels and other pitches are untouched; register the channel as planned separately when production starts. Record only decisions the user made.",
    input: decidePitchSchema,
    readOnly: false,
  },
  reels_list_local_media: {
    description:
      "List one explicitly selected local folder with pagination. Returns media files and subfolders only; no recursion, symlink traversal or content reads. Use returned paths to connect footage and finished materials.",
    input: z.strictObject({
      directory: localPathSchema,
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(200).default(100),
    }),
    readOnly: true,
  },
  reels_get_app_state: {
    description:
      "Read live editor selection, unsaved changes, current time, runtime availability and render jobs. Start here; unsaved UI changes must not be overwritten.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_list_projects: {
    description:
      "List saved editing projects, production dashboard entries and instagramReels.items (latest cached owner Reels, newest first, including mobile posts without cards). Check status and asOf before inferring publication. projectIds are exact link matches. Editing tools take editorProjects[].id; content tools take dashboard.projects[].id. projectStates[] is the shared reading of each entry (complete, scheduled, channel_pending, review, in_progress; needsUserReview); use it instead of judging stage alone. projects[].priority is the user's working order (1 first); rank by state, then priority. stage done means the work is finished, not that anything was posted. Content prose remains in the content workspace.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_get_project: {
    description:
      "Read a saved project and its updatedAt revision before editing or rendering. Does not change the selected UI project.",
    input: z.strictObject({ projectId: id }),
    readOnly: true,
  },
  reels_open_project: {
    description:
      "Open a saved project in the app. Refuses to replace unsaved UI edits.",
    input: z.strictObject({ projectId: id }),
    readOnly: false,
  },
  reels_import_video: {
    description:
      "Import an explicitly selected local video without changing its source. Optionally reuse settings from a revision-checked project; creates a new project, not an overwrite. The original plays directly; no playback copy is made on import.",
    input: z.strictObject({
      sourcePath: absolutePath,
      reuse: z
        .strictObject({ projectId: id, expectedUpdatedAt: revision })
        .optional(),
    }),
    readOnly: false,
  },
  reels_update_project: {
    description:
      "Patch only specified place-guide, body-caption, or cover fields. Coordinates select manual placement unless explicitly overridden. Caption items replace the full list; omitted fields are preserved. hookSize:null restores template sizing; crop:null and adjust:null remove the cover crop and background correction. cover.sourceMode selects the editing source or the attached cover original. Returns a new revision.",
    input: z.strictObject({
      projectId: id,
      expectedUpdatedAt: revision,
      patch: settingsPatchSchema,
    }),
    readOnly: false,
  },
  reels_set_cover_source: {
    description:
      "Attach a separate cover original (MOV/MP4 video or PNG/JPG/WebP still) to one saved project with sourcePath, or detach it with remove:true. Exactly one is required. The editing source file and settings stay unchanged; only the cover reads the new original, cropped and corrected separately. Returns a new revision. Never copies, moves or edits the original file.",
    input: z
      .strictObject({
        projectId: id,
        expectedUpdatedAt: revision,
        sourcePath: absolutePath.optional(),
        remove: z.boolean().optional(),
      })
      .refine(
        (value) => (value.sourcePath !== undefined) !== (value.remove === true),
        { path: ["sourcePath"], message: "sourcePath or remove:true, not both." },
      ),
    readOnly: false,
  },
  reels_preview_frame: {
    description:
      "Generate a real PNG and resolved style manifest for one saved project revision. Video uses time; cover uses settings.cover.time. Check only the requested visual change rather than extracting every frame.",
    input: z
      .strictObject({
        projectId: id,
        expectedUpdatedAt: revision,
        kind: z.enum(["video", "cover"]),
        time: z
          .number()
          .min(0)
          .optional()
          .describe("Seconds. Required when kind is video."),
      })
      .refine((value) => value.kind !== "video" || value.time !== undefined, {
        path: ["time"],
        message: "time is required when kind is video.",
      }),
    readOnly: true,
  },
  reels_start_render: {
    description:
      "Render video, cover, or both to a new absolute output path. Never overwrites files. Returns a job ID immediately; poll get_render_job until terminal. Does not publish or upload. App owns the job after MCP disconnects.",
    input: z.strictObject({
      projectId: id,
      expectedUpdatedAt: revision,
      target: z.enum(["video", "cover", "both"]),
      outputPath: absolutePath,
    }),
    readOnly: false,
  },
  reels_get_render_job: {
    description:
      "Read actual render progress, terminal state, errors, output paths and style manifest paths. A running job is not completion.",
    input: z.strictObject({ jobId: id }),
    readOnly: true,
  },
  reels_cancel_render: {
    description:
      "Cancel an existing render and wait for its process cleanup. Original media is preserved.",
    input: z.strictObject({ jobId: id }),
    readOnly: false,
  },
  reels_list_templates: {
    description:
      "List templates and their current defaults supported by the bundled engine. Per-content choices do not become global defaults. Output manifests are the evidence of resolved styles.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_photos_status: {
    description:
      "Read Photos helper status and existing authorization. This does not grant Photos permission.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_photos_find: {
    description: "Find Photos assets on one explicit local capture date by media kind, inclusive duration in seconds and filename substring. Defaults to videos. Replaces the current date index; reads metadata only, without OCR or content analysis. Returns every match with groupId/indexRunId/asset id for photos_inspect and import_photos_video. Originals remain untouched; import is a separate explicit action.",
    input: photosFindInput,
    readOnly: false,
  },
  reels_photos_search: {
    description: "Search Photos without knowing a capture date. Filter by GPS center/radius, OCR text, or both. Optional inclusive dates narrow the library. Creates a temporary candidate snapshot without replacing the current date index. OCR examines photo/video preview images, not every video frame; misses are possible. Returns scanned count, failures and nextOffset; continue pages even when matches is empty. No Photos changes.",
    input: z.strictObject({
      text: z.string().trim().min(1).max(100).optional(),
      location: z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), radiusMeters: z.number().min(1).max(100000) }).optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      pageSize: z.number().int().min(1).max(10).default(5),
    }).refine(value => !!value.text || !!value.location, "Provide OCR text or location"),
    readOnly: true,
  },
  reels_photos_search_page: {
    description: "Continue a Photos search snapshot using its searchId and nextOffset. Offset counts candidates scanned, not matches. Snapshots expire after 30 minutes or helper restart. OCR failures are reported separately. Does not change the current date index.",
    input: z.strictObject({ searchId: nativeID, offset: z.number().int().min(0), pageSize: z.number().int().min(1).max(10).default(5) }),
    readOnly: true,
  },
  reels_photos_index: {
    description:
      "Index an explicitly requested local capture date through the Photos helper. Requires existing Photos permission and returns index-run identifiers used by subsequent tools.",
    input: z.strictObject({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    readOnly: false,
  },
  reels_photos_groups: {
    description:
      "List groups from the current Photos index. Index-run identifiers are temporary, not persistent editing project IDs.",
    input: z.strictObject({ level: z.enum(["coarse", "fine"]) }),
    readOnly: true,
  },
  reels_photos_group: {
    description: "Read assets and metadata in one current Photos group.",
    input: z.strictObject({ groupId: nativeID, indexRunId: nativeID }),
    readOnly: true,
  },
  reels_photos_inspect: {
    description:
      "Generate one bounded evidence page with sample paths, OCR and privacy flags. Does not move or delete Photos assets.",
    input: z.strictObject({
      groupId: nativeID,
      indexRunId: nativeID,
      page: z.number().int().min(1),
      pageSize: z.number().int().min(1).max(10),
    }),
    readOnly: true,
  },
  reels_photos_catalog: {
    description:
      "Read the saved Photos capture list: every date indexed through this app, its groups, asset counts, included/excluded choices and linked edit projects. Survives app and helper restarts, so a different date can be inspected without re-indexing. With localDate, returns that day's saved view; includeAssets adds per-asset metadata and review state (bounded by the saved list). Reads the app profile only: no Photos access, no originals copied. Use photos_catalog_verify before trusting a saved list for new work.",
    input: z.strictObject({
      localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      includeAssets: z.boolean().default(false),
    }),
    readOnly: true,
  },
  reels_photos_catalog_select: {
    description:
      "Record the review decision (included, excluded or undecided) for assets of one saved capture date, so it is restored after restart and visible to the desktop UI. Only the saved list changes: Photos originals, albums and metadata stay untouched. Asset IDs the saved list does not know are reported as unknownAssetIds and ignored. Nothing is exported, moved or deleted.",
    input: z.strictObject({
      localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      assetIds: z.array(nativeID).min(1).max(500),
      state: z.enum(photoReviewStates),
    }),
    readOnly: false,
  },
  reels_photos_catalog_verify: {
    description:
      "Compare a saved Photos capture date with what Photos holds now. Re-indexes that date only when it is not the current in-memory index (this replaces the current date index, like photos_find), then records the new run and reports added and missing assets, index-run and permission changes, and which reviewed assets disappeared. A limited permission is reported as permission-limited, not as deletion. Reads Photos metadata only; no original is copied, moved or deleted, and an export or move must not be planned from the saved list before this passes.",
    input: z.strictObject({
      localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
    readOnly: false,
  },
  reels_get_photos_sync: {
    description:
      "Read the reports of the daily Photos sync, newest first: status (copied, nothing-new, permission-required, disk-limit, partial, interrupted, failed, running), capture dates read, copied videos/photos and bytes, skipped (known, screenshots, excluded, missingCopy), failures and remaining items that the next run retries, and each visit with its time, counts and the cards that already used it. Counts are absent when Photos could not be read; do not report them as zero. Read-only and works without Photos permission. The sync only copies into app storage; to put a visit on a card use reels_import_photos_bundle, which reuses these copies.",
    input: getPhotosSyncInput,
    readOnly: true,
  },
  reels_import_photos_bundle: {
    description:
      "Default way to bring one visit's Photos material to the dashboard: copy every photo and video of a current Photos group (or only the listed assetIds) into app storage and attach them all to one existing content card. Videos become edit projects linked to that card (no separate card per video, no merge needed); photos and Live Photo motion videos become footage resources on the card. Photos originals stay untouched: read and copy only, no deletion, move, album or metadata change. Idempotent: assets imported before are reused, not copied again, so rerunning after a partial failure is safe. A video already linked to another card stays there and is reported as linked-elsewhere with ownerId. Per-asset failures are reported, not retried. A large group or iCloud download can outlast one call; the import keeps running in the app, and repeating the same call later returns the result without copying again. Split very large groups with assetIds.",
    input: z.strictObject({
      projectId: z.string().min(1).max(160).describe("Existing content card ID, e.g. content:example."),
      groupId: nativeID,
      indexRunId: nativeID,
      assetIds: z.array(nativeID).min(1).max(500).optional().describe("Subset of the group; omit to import the whole group."),
    }),
    readOnly: false,
  },
  reels_import_photos_video: {
    description:
      "Import a selected video from the current Photos index into a new edit project. Copies the original into app storage through the checked materialization service; the Photos original stays untouched (no deletion, move, album or metadata change). Use this to put Photos videos on the dashboard.",
    input: z.strictObject({
      groupId: nativeID,
      indexRunId: nativeID,
      assetId: nativeID,
    }),
    readOnly: false,
  },
  reels_get_api_credits: {
    description:
      "Check the desktop app's shared OpenAI and Claude API credit status: configured official key readiness, balance observation and exclusiveSpend note (both informational: transcription calls go out whenever the official key is present, with no launch switch and no balance, freshness, expiry or reserve check), reason (blocking: no-key; informational: no-observation, stale-observation, credit-expired), and per-feature state (meeting-notes and episode-transcript transcription are on whenever the key is present; inline-suggest keeps its own REELS_SUGGEST_API provider choice). Never returns API keys or makes network requests. Call this first to diagnose why OpenAI transcription is unavailable.",
    input: z.strictObject({}),
    readOnly: true,
  },
  reels_transcribe_audio: {
    description:
      "Transcribe a local audio or video file (.wav, .m4a, .mp3, .mp4, .mov, .m4v, .webm, .ogg, .flac, up to 2 hours) using Reels Dashboard's built-in OpenAI gpt-transcribe API pipeline. Extracts mono 16kHz audio locally with FFmpeg while stripping video, metadata and original filename, reserves and settles shared OpenAI API credit, and returns the transcript text. Footage with no intelligible speech is not an error: it returns text \"\" with empty: true and writes no outputPath file. A refused call reports the HTTP status and provider error code (e.g. 429 insufficient_quota), so a credit problem is read from that, not guessed. Requires only an official OpenAI API key (check with reels_get_api_credits); there is no launch switch and no balance pre-check. Optional context provides proper-noun hints (first 180 chars sent); optional outputPath saves the transcript to a new file without overwriting existing files.",
    input: transcribeAudioInput,
    readOnly: false,
  },
  reels_transcribe_episode: {
    description:
      "Transcribe a YouTube episode card's source video (.mov, .mp4, .m4v) using local mlx_whisper for word-level timestamps (transcript.json, words.json, transcript.md) plus OpenAI gpt-transcribe aligned onto those word timestamps (transcript.api.json, transcript.api.md) when the official OpenAI API key is present, and attach the generated files to the episode card. Reuses per-version cached transcripts and never overwrites existing files. If sourcePath is omitted, uses the single linked video footage on the card; if workDirectory is omitted, infers EPxx/work from EPxx/source. Note: long videos may exceed the 180s MCP/CLI call timeout while continuing in the app; re-calling reuses cached results.",
    input: transcribeEpisodeInput,
    readOnly: false,
  },
} as const;
export type ToolName = keyof typeof toolDefinitions;
