import { z } from "zod";
import { localPathSchema } from "../../../domain/content/local-resources";
import type { Dashboard } from "../../../domain/content/project";
import { fullProjectList, projectListInput, projectListSummary } from "../../../domain/content/project-list";
import { patchProject, settingsPatchSchema } from "../../../domain/editing/agent-session";
import { instagramReelList } from "../../../domain/insights/instagram-insights";
import type { AgentPorts } from "../api/ports";
import { currentProject } from "../api/current-project";
import { progressList } from "../api/run-progress";
import { absolutePath, id, revision } from "../model/inputs";
import { editorProjectWrite, projectSummary } from "../model/reads";
import { defineTool, toolGroup } from "../model/tool";

const ids = { projectId: "editor-project" } as const;

const templates = {
  cover: [
    {
      id: "rosy-auto",
      sizing: "two-line shared size fitted to 80% width",
      alignment: "left",
      x: 0.07,
    },
    {
      id: "rosy-large",
      hookSize: 185,
      referenceWidth: 2160,
      alignment: "left",
      x: 0.07,
    },
    {
      id: "rosy-follow",
      alignment: "left",
      outputSize: [1080, 1920],
      signature: "editable English account and optional rose",
      fields: [
        "hook",
        "followCta",
        "followSignature",
        "followDarkness",
      ],
      output: "standalone closing-card PNG; no automatic append",
    },
  ],
  place: {
    materials: ["none", "tape", "rectangle"],
    group: "pin and description share one horizontal center",
    defaultX: 0.5,
  },
  semantics:
    "Cover hook/signature, place guide, and body captions are independent. Existing source text/audio is preserved; no automatic color grading or timeline cuts.",
};

type InstagramReels = ReturnType<typeof instagramReelList>;
async function listInstagramReels(ports: AgentPorts, dashboard: Dashboard) {
  const items: InstagramReels["items"] = [];
  const empty = { asOf: null, mayBePartial: true, total: null, unlinked: null, items };
  if (!ports.latestInstagramSnapshot) return { ...empty, status: "unavailable" };
  try {
    const snapshot = await ports.latestInstagramSnapshot();
    return snapshot
      ? instagramReelList(snapshot, dashboard.projects)
      : { ...empty, status: "no_snapshot" };
  } catch {
    // A missing or corrupt private cache must not block the rest of the board.
    return { ...empty, status: "read_error" };
  }
}

export const editorGroup = toolGroup({ summary: "Editing projects in the app: state, read, open, import and patch.", guide: "editing" }, {
  reels_list_local_media: defineTool({
    summary: "Media files and subfolders of one folder.",
    description:
      "List one explicitly selected local folder with pagination. Returns media files and subfolders only; no recursion, symlink traversal or content reads. Use returned paths to connect footage and finished materials.",
    input: z.strictObject({
      directory: localPathSchema.describe("Absolute path of the folder to list."),
      offset: z.number().int().min(0).default(0).describe("Entries to skip."),
      limit: z.number().int().min(1).max(200).default(100).describe("At most this many entries."),
    }),
    readOnly: true,
    run: ({ content }, input) => content.listFolder(input.directory, input.offset, input.limit),
  }),
  reels_get_app_state: defineTool({
    summary: "What is open and unsaved, and running jobs.",
    description:
      "Read live editor selection, unsaved changes, current time, runtime availability, render jobs, slow-motion jobs, iCloud downloads and deliveries. Start here; unsaved UI changes must not be overwritten.",
    input: z.strictObject({}),
    readOnly: true,
    run: async ({ downloads, editor, icloud, session, slowmo }) => ({
      context: session.context,
      busy: editor.busy,
      runtime: await editor.runtime(),
      jobs: editor.activeJobs(),
      slowmoJobs: slowmo?.list() ?? [],
      icloudDownloads: (await downloads?.list()) ?? { jobs: [], copies: [] },
      deliveries: (await icloud?.list()) ?? [],
    }),
  }),
  reels_list_projects: defineTool({
    summary: "Cards, editing projects and recent Reels.",
    description:
      "List production cards, saved editing projects and the connected owner's Instagram Reels. view:\"summary\" is enough to find a card, judge where it stands and get the revision (dashboard.updatedAt); view:\"full\", the default, has every stored field and can pass 400,000 characters. A card's state is complete, scheduled, channel_pending, review or in_progress, plus needsUserReview: read it from dashboard.projects[].state in a summary and from projectStates[] in full, instead of judging stage alone. stage done means the work is finished, not that anything was posted. priority is the user's working order (1 first); rank by state, then priority. A summary has 100 cards unless limit says otherwise, unfinished ones first, with dashboard.total and nextOffset, and the 10 latest editorProjects and Reels with their totals. To see whether a card already exists use query instead of reading the list: a card missing from one page may be on the next. Resource paths, post URLs and dates of a card are in get_content; the whole Reels list, including mobile posts without cards, is instagramReels.items of view:\"full\". Check status and asOf before inferring publication; projectIds are exact link matches. Editing tools take editorProjects[].id; content tools take dashboard.projects[].id. Content prose remains in the content workspace.",
    input: projectListInput,
    readOnly: true,
    cli: { sample: { view: "summary" }, smaller: [{ view: "summary" }, { limit: 50 }] },
    run: async (ports, input) => {
      const dashboard = await ports.dashboard();
      const now = new Date();
      const lists = {
        dashboard,
        instagramReels: await listInstagramReels(ports, dashboard),
        editorProjects: await ports.editor.list(),
        projectProgress: await progressList(ports),
      };
      return input.view === "summary" ? projectListSummary(lists, input, now) : fullProjectList(lists, input, now);
    },
  }),
  reels_get_project: defineTool({
    summary: "One editing project and its revision.",
    description:
      "Read a saved project and its updatedAt revision before editing or rendering. Does not change the selected UI project.",
    input: z.strictObject({ projectId: id }),
    readOnly: true,
    cli: { ids, positional: "projectId" },
    run: ({ editor }, input) => editor.load(input.projectId),
  }),
  reels_open_project: defineTool({
    summary: "Open an editing project in the app.",
    description: "Open a saved project in the app. Refuses to replace unsaved UI edits.",
    input: z.strictObject({ projectId: id }),
    readOnly: false,
    lock: "editor",
    cli: { ids },
    // The project itself does not say whether it is the open one.
    failure: { state: { command: "status" } },
    run: async (ports, input) => {
      const { editor, session } = ports;
      session.assertWritable();
      if (editor.busy) throw new Error("EDITOR_BUSY: 진행 중인 편집 작업을 마친 뒤 열어주세요.");
      const project = await editor.load(input.projectId);
      ports.open(project);
      return project;
    },
  }),
  reels_import_video: defineTool({
    summary: "Make an editing project from a video file.",
    description:
      "Import an explicitly selected local video without changing its source. Optionally reuse settings from a revision-checked project; creates a new project, not an overwrite. The original plays directly; no playback copy is made on import.",
    input: z.strictObject({
      sourcePath: absolutePath.describe("Video file to import. Never modified."),
      reuse: z
        .strictObject({ projectId: id, expectedUpdatedAt: revision })
        .optional()
        .describe("Start with the settings of this project, at the revision you read."),
    }),
    readOnly: false,
    lock: "editor",
    cli: { ids: { "reuse.projectId": "editor-project" } },
    failure: {
      // A new project; the reused one does not change.
      list: projectSummary,
      revision: {
        command: "get-project",
        by: { from: "reuse.projectId", flag: "project-id" },
        field: "updatedAt",
      },
    },
    run: async (ports, input) => {
      const reuse = input.reuse ? await currentProject(ports, input.reuse) : undefined;
      return ports.editor.importVideo(input.sourcePath, reuse?.settings);
    },
  }),
  reels_update_project: defineTool({
    summary: "Change place, caption or cover settings.",
    description:
      "Patch only specified place-guide, body-caption, or cover fields. Coordinates select manual placement unless explicitly overridden. Caption items replace the full list; omitted fields are preserved. hookSize:null restores template sizing; crop:null and adjust:null remove the cover crop and background correction. cover.sourceMode selects the editing source or the attached cover original. Returns a new revision.",
    input: z.strictObject({
      projectId: id,
      expectedUpdatedAt: revision,
      patch: settingsPatchSchema.describe("Only the fields to change, under place, captions and cover."),
    }),
    readOnly: false,
    lock: "editor",
    cli: { ids, sample: { patch: `'{"cover":{"time":7.25}}'` } },
    failure: editorProjectWrite,
    run: async (ports, input) => {
      const project = await currentProject(ports, input);
      return ports.editor.save(patchProject(project, input.expectedUpdatedAt, input.patch));
    },
  }),
  reels_set_cover_source: defineTool({
    summary: "Attach or detach a separate cover original.",
    description:
      "Attach a separate cover original (MOV/MP4 video or PNG/JPG/WebP still) to one saved project with sourcePath, or detach it with remove:true. Exactly one is required. The editing source file and settings stay unchanged; only the cover reads the new original, cropped and corrected separately. Returns a new revision. Never copies, moves or edits the original file.",
    input: z
      .strictObject({
        projectId: id,
        expectedUpdatedAt: revision,
        sourcePath: absolutePath.optional().describe("Video or image to use as the cover original."),
        remove: z.boolean().optional().describe("Detach the cover original instead."),
      })
      .refine(
        (value) => (value.sourcePath !== undefined) !== (value.remove === true),
        { path: ["sourcePath"], message: "sourcePath or remove:true, not both." },
      ),
    readOnly: false,
    cli: { ids, sample: { sourcePath: "/abs/cover.png" } },
    failure: editorProjectWrite,
    run: async (ports, input) =>
      ports.editor.setCoverSource(
        await currentProject(ports, input),
        input.remove ? null : (input.sourcePath ?? null),
      ),
  }),
  reels_list_templates: defineTool({
    summary: "Cover and place templates with defaults.",
    description:
      "List templates and their current defaults supported by the bundled engine. Per-content choices do not become global defaults. Output manifests are the evidence of resolved styles.",
    input: z.strictObject({}),
    readOnly: true,
    run: () => templates,
  }),
});
