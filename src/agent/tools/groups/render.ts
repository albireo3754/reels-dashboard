import { z } from "zod";
import { slowmoJobInput, slowmoStartInput } from "../../../domain/editing/slowmo";
import { coverPreferencesSchema } from "../../../domain/publishing/clip-upload";
import { currentProject } from "../api/current-project";
import { requirePort } from "../api/ports";
import { absolutePath, id, revision } from "../model/inputs";
import { defineTool, toolGroup } from "../model/tool";

export const renderGroup = toolGroup("Preview frames, renders, slow-motion copies and the cover signature they use.", {
  reels_get_cover_preferences: defineTool({
    description:
      "Read this app profile's local cover signature. Defaults to the public placeholder; never shared in dashboard snapshots.",
    input: z.strictObject({}),
    readOnly: true,
    run: (ports) => requirePort(ports, "coverPreferences").get(),
  }),
  reels_set_cover_preferences: defineTool({
    description:
      "Save the local cover signature for subsequent rosy-auto/rosy-large previews and renders. Existing images and explicit rosy-follow signatures are unchanged.",
    input: coverPreferencesSchema,
    readOnly: false,
    run: (ports, input) => requirePort(ports, "coverPreferences").set(input),
  }),
  reels_start_slowmo: defineTool({
    description:
      "Make a smooth slow-motion copy of a video file: GPU optical-flow frame interpolation (Apple Vision flow + Metal warp/blend) draws the in-between frames so a 30 fps clip slowed to 0.5x stays smooth instead of repeating frames. Default speed 0.5, output fps = source rate rounded (at most 60); start/end pick the source range (max 60 s of source, 600 s of result). Hardware encoding only: SDR -> H.264, HDR (HLG/PQ) stays HDR as HEVC Main10 (Dolby Vision metadata is not kept). Display rotation is kept; audio is removed. Returns a job ID at once; poll reels_get_slowmo_job until succeeded/failed/cancelled (result has outputPath, bytes, frames, interpolatedFrames, elapsedMs, warnings). Fast motion across the frame, objects crossing each other and scene cuts can show warping; check the result. Source is never changed; existing outputs need overwrite. Not registered to any project.",
    input: slowmoStartInput,
    readOnly: false,
    cli: { sample: { outputPath: "/abs/slow.mov", speed: "0.5" } },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "slowmo").start(input);
    },
  }),
  reels_get_slowmo_job: defineTool({
    description:
      "Read a slow-motion job: state, percent, result or error. A running job is not completion. Jobs are kept in memory until the app quits.",
    input: slowmoJobInput,
    readOnly: true,
    run: (ports, input) => requirePort(ports, "slowmo").get(input.jobId),
  }),
  reels_cancel_slowmo: defineTool({
    description:
      "Cancel a slow-motion job and wait for the native process to stop. The partial output is removed; the source is untouched.",
    input: slowmoJobInput,
    readOnly: false,
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "slowmo").cancel(input.jobId);
    },
  }),
  reels_preview_frame: defineTool({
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
    image: { field: "image", text: ["manifest", "displaySize"], invalid: "Invalid preview image" },
    cli: { sample: { kind: "cover" } },
    run: async (ports, input) => {
      const project = await currentProject(ports, input);
      const time = input.kind === "cover" ? project.settings.cover.time : input.time!;
      return ports.preview(project, time, input.kind);
    },
  }),
  reels_start_render: defineTool({
    description:
      "Render video, cover, or both to a new absolute output path. Never overwrites files. Returns a job ID immediately; poll get_render_job until terminal. Does not publish or upload. App owns the job after MCP disconnects.",
    input: z.strictObject({
      projectId: id,
      expectedUpdatedAt: revision,
      target: z.enum(["video", "cover", "both"]),
      outputPath: absolutePath,
    }),
    readOnly: false,
    lock: "editor",
    cli: { wait: true, sample: { outputPath: "/abs/new.mov" } },
    // The project does not say whether its job started; the job list does.
    failure: { state: { command: "status" } },
    run: async (ports, input) =>
      ports.editor.render(await currentProject(ports, input), input.outputPath, input.target),
  }),
  reels_get_render_job: defineTool({
    description:
      "Read actual render progress, terminal state, errors, output paths and style manifest paths. A running job is not completion.",
    input: z.strictObject({ jobId: id }),
    readOnly: true,
    cli: { wait: true },
    run: ({ editor }, input) => editor.job(input.jobId),
  }),
  reels_cancel_render: defineTool({
    description: "Cancel an existing render and wait for its process cleanup. Original media is preserved.",
    input: z.strictObject({ jobId: id }),
    readOnly: false,
    lock: "editor",
    run: async ({ editor }, input) => {
      await editor.job(input.jobId);
      await editor.cancel(input.jobId);
      return editor.job(input.jobId);
    },
  }),
});
