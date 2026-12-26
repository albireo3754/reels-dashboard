import type { z } from "zod";
import { editsTools, type EditsToolName } from "../../../domain/publishing/edits";
import { instagramPublishInput } from "../../../domain/publishing/instagram-publish";
import { requirePort } from "../api/ports";
import { defineTool, toolGroup, type ToolSpec } from "../model/tool";

type Schema<Name extends EditsToolName> = Extract<(typeof editsTools)[Name]["input"], z.ZodType>;
/** The engine checks the same schema again, so description, input and readOnly stay in the domain contract. */
const editsTool = <Name extends EditsToolName>(
  name: Name,
  summary: string,
  more: Pick<ToolSpec<Schema<Name>>, "cli" | "image" | "failure"> = {},
) =>
  defineTool<Schema<Name>>({
    ...editsTools[name],
    summary,
    input: editsTools[name].input as Schema<Name>,
    // Edits keeps its own state; nothing in the dashboard shows what a click did.
    ...(editsTools[name].readOnly ? {} : { failure: { state: { command: "edits-status" } } }),
    ...more,
    run: ({ edits }, input) => {
      if (!edits) throw new Error("EDITS_UNAVAILABLE: desktop Edits service is not connected");
      return edits.request(name, input);
    },
  });

const automationTools = {
  reels_edits_status: editsTool("reels_edits_status", "The Edits app, its helper's trust and the screen lock."),
  reels_edits_ax_tree: editsTool("reels_edits_ax_tree", "Bounded accessibility tree of Edits."),
  reels_edits_ax_find: editsTool("reels_edits_ax_find", "Find Edits controls by role, id or label.", {
    cli: { sample: { selector: `'{"identifier":"editor.timecode"}'` } },
  }),
  reels_edits_ax_press: editsTool("reels_edits_ax_press", "Press one observed Edits control.", {
    cli: {
      sample: {
        target: `'{"pid":1,"root":"application","path":[0],"fingerprint":"observed-target"}'`,
        intent: "editor-control",
      },
    },
  }),
  reels_edits_ax_set_value: editsTool("reels_edits_ax_set_value", "Set one observed Edits value and read it back.", {
    cli: {
      sample: {
        target: `'{"pid":1,"root":"application","path":[0],"fingerprint":"observed-target"}'`,
        intent: "clip-volume",
        value: "0",
      },
    },
  }),
  reels_edits_menu: editsTool("reels_edits_menu", "Run an allowed Edits menu item.", {
    cli: { sample: { path: "'File>Import Media'" } },
  }),
  reels_edits_screenshot: editsTool("reels_edits_screenshot", "Capture an Edits window as an image.", {
    image: { field: "image", invalid: "Invalid Edits screenshot" },
  }),
  reels_edits_open_project: editsTool("reels_edits_open_project", "Open a named Edits project.", {
    cli: { ids: { projectId: "edits-project" }, sample: { name: "'Example project'" } },
  }),
  reels_edits_import_media: editsTool("reels_edits_import_media", "Import local files into the open Edits project."),
  reels_edits_clip_list: editsTool("reels_edits_clip_list", "Clips on the open Edits timeline.", {
    cli: { ids: { projectId: "edits-project" } },
  }),
  reels_edits_clip_trim: editsTool("reels_edits_clip_trim", "Trim an Edits clip inward.", {
    cli: { sample: { inSeconds: "0", outSeconds: "1" } },
  }),
  reels_edits_clip_mute: editsTool("reels_edits_clip_mute", "Mute or unmute an Edits clip."),
  reels_edits_text_add: editsTool("reels_edits_text_add", "Add a text to the Edits timeline."),
  reels_edits_text_set: editsTool("reels_edits_text_set", "Change one Edits text and its duration."),
  reels_edits_audio_search: editsTool("reels_edits_audio_search", "Search Edits' own audio library."),
  reels_edits_audio_add: editsTool("reels_edits_audio_add", "Add a found audio at the timeline start."),
  reels_edits_audio_volume: editsTool("reels_edits_audio_volume", "Set the volume of one Edits audio clip."),
  reels_edits_audio_segment: editsTool("reels_edits_audio_segment", "Choose which part of an Edits audio plays."),
  reels_edits_export: editsTool("reels_edits_export", "Export the Edits project to a new file.", {
    failure: {
      state: { command: "edits-status" },
      hint: "The status does not list exports, so also look for the file at outputPath.",
    },
  }),
} satisfies Record<EditsToolName, unknown>;

export const editsGroup = toolGroup({ summary: "Edits app automation through Dashboard main and its native AX helper.", guide: "edits" }, {
  ...automationTools,
  reels_publish_instagram: defineTool({
    summary: "Publish one reviewed Edits project.",
    description:
      "Publish one reviewed Edits project through the local Mac UI. check validates inputs and permissions; --dry-run exports and fills the actual share window, returning its screenshot without publishing; now exports and shares once to Everyone; status only checks the receipt. Use now only for an explicitly authorized publication. If pending, use status.",
    input: instagramPublishInput,
    readOnly: false,
    cliOnly: true,
    effects: { openWorld: true },
    cli: { ids: { projectId: "content-card", editsProjectId: "edits-project" } },
    // The receipt of the last attempt; this mode never publishes.
    failure: { state: { command: "publish-instagram --mode status", by: "projectId" } },
    run: (ports, input) => {
      if (input.dryRun || input.mode === "now") ports.session.assertWritable();
      return requirePort(ports, "publishInstagram")(input);
    },
  }),
});
