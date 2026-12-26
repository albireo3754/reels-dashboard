import { z } from "zod";
import { clipUploadInput } from "../../../domain/publishing/clip-upload";
import {
  configureOutboundInput,
  icloudDeliveryInput,
  icloudStatusInput,
} from "../../../domain/publishing/icloud-delivery";
import {
  downloadCleanupInput,
  downloadGetInput,
  downloadIdInput,
  downloadStartInput,
  type DownloadJobState,
} from "../../../domain/publishing/icloud-download";
import { publishReadinessInput } from "../../../domain/publishing/publish-readiness";
import { requirePort } from "../api/ports";
import { cardWrite } from "../model/reads";
import { defineTool, toolGroup, type ToolWait } from "../model/tool";

const ids = { projectId: "content-card" } as const;
const downloadJob = { jobId: "download-job" } as const;
const downloadWait: ToolWait<{
  state: DownloadJobState;
  totals?: { files: number; alreadyLocal: number; downloaded: number };
}> = {
  name: "download",
  poll: "get-icloud-download-job",
  idField: "jobId",
  states: {
    preflighting: "running",
    running: "running",
    succeeded: "done",
    // Not every file is here, so it must not read as a success.
    partial: "failed",
    failed: "failed",
    cancelled: "cancelled",
  },
  progress: ({ totals }) => (totals ? `${totals.alreadyLocal + totals.downloaded}/${totals.files} files` : ""),
  hints: {
    partial:
      "Some of the files are here: .error.job.totals counts them and .error.job.files[].error says why the others are not.",
  },
};
/** Downloads, copies and deliveries are listed in the app state. */
const appState = { command: "get-app-state" };

export const deliveryGroup = toolGroup({ summary: "iCloud downloads, local copies, outbound delivery, readiness and clip bundles.", guide: "delivery" }, {
  reels_create_clip_upload_bundle: defineTool({
    summary: "Temporary upload copies: video, cover, text.",
    description:
      "Create temporary ASCII upload copies: video, JPEG cover, exact UTF-8 description and receipt, all with paths/bytes/SHA-256. Current outbound wins; otherwise latest recorded export or unique registered output. Ambiguity requires explicit videoPath/coverPath. Use get_content revision. No originals, outbound files, or dashboard state are changed; no upload. Remove the temporary folder after use; OS may also clear it.",
    input: clipUploadInput,
    readOnly: false,
    cli: { ids },
    failure: {
      revision: cardWrite.revision,
      hint: "No command lists upload bundles. Each call makes its own new /tmp/reels-clip-* folder and nothing else; the folder with receipt.json is a finished one.",
    },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "clipUpload").create(input);
    },
  }),
  reels_set_project_outbound: defineTool({
    summary: "Set a card's one iCloud delivery folder.",
    description:
      "Bind one persistent iCloud outbound directory to a project using get_content's revision. Repeated deliveries reuse this directory. Existing linked files can be adopted; unrelated files are not managed. A different directory is rejected once bound.",
    input: configureOutboundInput,
    readOnly: false,
    cli: { ids },
    failure: cardWrite,
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "icloud").configure(input);
    },
  }),
  reels_start_icloud_download: defineTool({
    summary: "Download chosen iCloud Drive items here.",
    description:
      "Download explicitly selected iCloud Drive files or folders on this Mac. Preflights disk space. recursive includes subfolders; localCopy optionally creates a managed analysis copy. Poll get_icloud_download_job.",
    input: downloadStartInput,
    readOnly: false,
    effects: { openWorld: true },
    cli: { wait: downloadWait, sample: { paths: `'["/Users/example/Library/Mobile Documents/com~apple~CloudDocs/Shared/clip.mov"]'` } },
    failure: { state: appState },
    run: (ports, input) => requirePort(ports, "downloads").start(input),
  }),
  reels_get_icloud_download_job: defineTool({
    summary: "Progress and failures of an iCloud download.",
    description: "Read a paged Drive download job, per-file hydration, copy progress and failures.",
    input: downloadGetInput,
    readOnly: true,
    cli: { ids: downloadJob, wait: downloadWait, positional: "jobId" },
    run: (ports, input) => requirePort(ports, "downloads").get(input),
  }),
  reels_cancel_icloud_download: defineTool({
    summary: "Stop an iCloud download and its copying.",
    description:
      "Stop the app's download requests, observation and local copying. macOS may finish requests already submitted.",
    input: downloadIdInput,
    readOnly: false,
    cli: { ids: downloadJob },
    failure: { state: { command: "get-icloud-download-job", by: "jobId" } },
    run: (ports, input) => requirePort(ports, "downloads").cancel(input.jobId),
  }),
  reels_cleanup_icloud_download_copy: defineTool({
    summary: "Remove one local copy of a download.",
    description:
      "Remove a registered local analysis copy by copyId after checking ownership. Discover IDs with get_app_state.",
    input: downloadCleanupInput,
    readOnly: false,
    effects: { destructive: true },
    cli: { ids: { copyId: "download-copy" } },
    failure: { state: appState },
    run: (ports, input) => requirePort(ports, "downloads").cleanup(input.copyId),
  }),
  reels_icloud_status: defineTool({
    summary: "iCloud upload state of delivered files.",
    description:
      "Read native iCloud upload states for explicit files inside the configured delivery root. Reuses PhotosIndex verification; no copies, Photos permission request, deletion, or waiting. completed means every file is uploaded, not uploading and error-free. Local download currency is reported separately.",
    input: icloudStatusInput,
    readOnly: true,
    run: (ports, input) => requirePort(ports, "icloud").status(input.paths),
  }),
  reels_start_icloud_delivery: defineTool({
    summary: "Copy a card's files to its iCloud folder.",
    description:
      "Publish registered files into the project's saved outbound folder; never choose a version-specific folder. files is the complete current output set with stable names. Replaces managed files and archives prior versions locally; unrelated collisions are rejected. Read get_content for revision, then poll get_icloud_delivery. No Photos deletion or social publishing.",
    input: icloudDeliveryInput,
    readOnly: false,
    effects: { destructive: true, openWorld: true },
    cli: { ids },
    // The card does not list its deliveries.
    failure: { ...cardWrite, state: appState },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "icloud").start(input);
    },
  }),
  reels_get_publish_readiness: defineTool({
    summary: "Whether a card can be posted from the phone.",
    description:
      "Check whether a project can be posted to Instagram from the phone now: its saved iCloud outbound folder must hold final video, cover and post text (caption·pinned comment·reply) at the delivered sizes, all uploaded to iCloud. States: published, ready, uploading, upload-failed, changed, incomplete, not-delivered. Read-only; no copies, hashing, waiting or posting.",
    input: publishReadinessInput,
    readOnly: true,
    cli: { ids, positional: "projectId" },
    run: (ports, input) => requirePort(ports, "icloud").readiness(input),
  }),
  reels_get_icloud_delivery: defineTool({
    summary: "State of a delivery and its iCloud upload.",
    description:
      "Read a delivery job; after copying, refresh its native iCloud upload state once. Jobs last for this app instance; receipt and output files persist. After reconnect use the same job ID, never blindly repeat start. No blocking upload wait.",
    input: z.strictObject({ jobId: z.string().uuid() }),
    readOnly: true,
    cli: { ids: { jobId: "delivery-job" }, positional: "jobId" },
    run: (ports, input) => requirePort(ports, "icloud").get(input.jobId),
  }),
});
