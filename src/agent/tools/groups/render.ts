import { z } from "zod";
import type { RenderJob } from "../../../domain/editing/editor";
import { slowmoJobInput, slowmoStartInput, type SlowmoJob } from "../../../domain/editing/slowmo";
import { coverPreferencesSchema } from "../../../domain/publishing/clip-upload";
import { currentProject } from "../api/current-project";
import { requirePort } from "../api/ports";
import { absolutePath, id, revision } from "../model/inputs";
import { editorProjectWrite } from "../model/reads";
import { defineTool, toolGroup, type ToolWait } from "../model/tool";

const ids = { projectId: "editor-project" } as const;
const renderJob = { jobId: "render-job" } as const;
const slowmoJob = { jobId: "slowmo-job" } as const;
const renderWait: ToolWait<RenderJob> = {
  name: "render",
  poll: "get-render-job",
  idField: "id",
  states: { running: "running", completed: "done", failed: "failed", cancelled: "cancelled" },
  progress: ({ phase, progress }) => `${phase ?? ""} ${progress ?? ""}`,
  errorPrefix: "RENDER",
};
const slowmoWait: ToolWait<SlowmoJob> = {
  name: "slow motion",
  poll: "get-slowmo-job",
  idField: "id",
  states: { queued: "running", running: "running", succeeded: "done", failed: "failed", cancelled: "cancelled" },
  progress: ({ percent }) => `${percent ?? 0}%`,
};

export const renderGroup = toolGroup({ summary: "Preview frames, renders, slow-motion copies and the cover signature they use.", guide: "editing" }, {
  reels_get_cover_preferences: defineTool({
    summary: "The saved cover signature.",
    description:
      "Read this app profile's local cover signature. Defaults to the public placeholder; never shared in dashboard snapshots.",
    input: z.strictObject({}),
    readOnly: true,
    run: (ports) => requirePort(ports, "coverPreferences").get(),
  }),
  reels_set_cover_preferences: defineTool({
    summary: "Save the cover signature.",
    description:
      "Save the local cover signature for subsequent rosy-auto/rosy-large previews and renders. Existing images and explicit rosy-follow signatures are unchanged.",
    input: coverPreferencesSchema,
    readOnly: false,
    failure: { state: { command: "get-cover-preferences" } },
    run: (ports, input) => requirePort(ports, "coverPreferences").set(input),
  }),
  reels_start_slowmo: defineTool({
    summary: "Start a slow-motion copy of a video file.",
    description:
      "Make a smooth slow-motion copy of a video file: GPU optical-flow frame interpolation (Apple Vision flow + Metal warp/blend) draws the in-between frames so a 30 fps clip slowed to 0.5x stays smooth instead of repeating frames. Default speed 0.5, output fps = source rate rounded (at most 60); start/end pick the source range (max 60 s of source, 600 s of result). Hardware encoding only: SDR -> H.264, HDR (HLG/PQ) stays HDR as HEVC Main10 (Dolby Vision metadata is not kept). Display rotation is kept; audio is removed. Returns a job ID at once; poll reels_get_slowmo_job until succeeded/failed/cancelled (result has outputPath, bytes, frames, interpolatedFrames, elapsedMs, warnings). If the answer was lost, find the job by its outputPath in slowmoJobs of reels_get_app_state. Fast motion across the frame, objects crossing each other and scene cuts can show warping; check the result. Source is never changed; existing outputs need overwrite. Not registered to any project.",
    input: slowmoStartInput,
    readOnly: false,
    cli: { wait: slowmoWait, sample: { outputPath: "/abs/slow.mov", speed: "0.5" } },
    failure: {
      state: { command: "get-app-state" },
      hint: "A job that started is in .data.slowmoJobs under this outputPath.",
    },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "slowmo").start(input);
    },
  }),
  reels_get_slowmo_job: defineTool({
    summary: "State and result of a slow-motion job.",
    description:
      "Read a slow-motion job: state, percent, result or error. A running job is not completion. Jobs are kept in memory until the app quits.",
    input: slowmoJobInput,
    readOnly: true,
    cli: { ids: slowmoJob, wait: slowmoWait, positional: "jobId" },
    run: (ports, input) => requirePort(ports, "slowmo").get(input.jobId),
  }),
  reels_cancel_slowmo: defineTool({
    summary: "Cancel a slow-motion job.",
    description:
      "Cancel a slow-motion job and wait for the native process to stop. The partial output is removed; the source is untouched.",
    input: slowmoJobInput,
    readOnly: false,
    cli: { ids: slowmoJob },
    failure: { state: { command: "get-slowmo-job", by: "jobId" } },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "slowmo").cancel(input.jobId);
    },
  }),
  reels_preview_frame: defineTool({
    summary: "Render one frame or the cover as a PNG.",
    description:
      "Generate a real PNG and resolved style manifest for one saved project revision. Video uses time; cover uses settings.cover.time. Check only the requested visual change rather than extracting every frame.",
    input: z
      .strictObject({
        projectId: id,
        expectedUpdatedAt: revision,
        kind: z.enum(["video", "cover"]).describe("A frame of the video at time, or the cover."),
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
    image: { field: "image", text: ["manifest", "displaySize"], invalid: "Invalid preview image" },
    cli: { ids, sample: { kind: "cover" } },
    failure: { revision: editorProjectWrite.revision },
    run: async (ports, input) => {
      const project = await currentProject(ports, input);
      const time = input.kind === "cover" ? project.settings.cover.time : input.time!;
      return ports.preview(project, time, input.kind);
    },
  }),
  reels_start_render: defineTool({
    summary: "Render the video, the cover or both.",
    description:
      "Render video, cover, or both to a new absolute output path. Never overwrites files. Returns a job ID immediately; poll get_render_job until terminal. Does not publish or upload. App owns the job after MCP disconnects.",
    input: z.strictObject({
      projectId: id,
      expectedUpdatedAt: revision,
      target: z.enum(["video", "cover", "both"]).describe("What to render."),
      outputPath: absolutePath.describe("New absolute path in an existing folder. Never overwrites."),
    }),
    readOnly: false,
    lock: "editor",
    cli: { ids, wait: renderWait, sample: { target: "video", outputPath: "/abs/new.mov" } },
    // The project does not say whether its job started; the job list does.
    failure: { ...editorProjectWrite, state: { command: "status" } },
    run: async (ports, input) =>
      ports.editor.render(await currentProject(ports, input), input.outputPath, input.target),
  }),
  reels_get_render_job: defineTool({
    summary: "Progress and result of a render.",
    description:
      "Read actual render progress, terminal state, errors, output paths and style manifest paths. A running job is not completion.",
    input: z.strictObject({ jobId: id }),
    readOnly: true,
    cli: { ids: renderJob, wait: renderWait, positional: "jobId" },
    run: ({ editor }, input) => editor.job(input.jobId),
  }),
  reels_cancel_render: defineTool({
    summary: "Cancel a render.",
    description: "Cancel an existing render and wait for its process cleanup. Original media is preserved.",
    input: z.strictObject({ jobId: id }),
    readOnly: false,
    lock: "editor",
    cli: { ids: renderJob },
    failure: { state: { command: "get-render-job", by: "jobId" } },
    run: async ({ editor }, input) => {
      await editor.job(input.jobId);
      await editor.cancel(input.jobId);
      return editor.job(input.jobId);
    },
  }),
});
