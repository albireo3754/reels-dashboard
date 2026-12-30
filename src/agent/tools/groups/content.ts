import { z } from "zod";
import { contentInputSchema, setPublicationSchema } from "../../../domain/content/local-resources";
import { dashboardRevision, linkEditSchema, mergeProjectsSchema } from "../../../domain/content/production-project";
import { getSourceBoardSchema, setSourceBoardSchema } from "../../../domain/content/source-board";
import { decidePitchSchema, setPitchesSchema, topicBoard, topicGaps } from "../../../domain/content/topic-pitch";
import { weeklyGoalsView } from "../../../domain/planning/weekly-goals";
import { pageFields, pageOf, wantsPage } from "../../../shared/lib/page";
import { progressList, queueSignals } from "../api/run-progress";
import { cardWrite, projectSummary } from "../model/reads";
import { defineTool, toolGroup } from "../model/tool";

const ids = { projectId: "content-card" } as const;
/** Whether the entry is there, and the revision either way. */
const cardSearch = { command: projectSummary, by: { from: "content.id", flag: "query" } };
const mergeTarget = { command: "get-content", by: { from: "targetId", flag: "project-id" } };

export const contentGroup = toolGroup({ summary: "Production dashboard entries, linked edits and publication records.", guide: "content" }, {
  reels_merge_projects: defineTool({
    summary: "Merge source cards into one card.",
    description:
      "Merge explicit source dashboard cards into one target production project. Preserves files and edit bindings, creates a full pre-merge backup, and rejects stale revisions. Target title, stage, date and sharing win; differing publication URLs are rejected.",
    input: mergeProjectsSchema,
    readOnly: false,
    lock: "editor",
    // The source cards leave the board.
    effects: { destructive: true },
    cli: { ids: { targetId: "content-card", sourceIds: "content-card" } },
    failure: { state: mergeTarget, revision: { ...mergeTarget, field: "updatedAt" } },
    run: ({ content, editor, session }, input) => {
      session.assertWritable();
      if (editor.busy) throw new Error("BUSY");
      if (!content.merge) throw new Error("UNSUPPORTED");
      return content.merge(input);
    },
  }),
  reels_link_project_edit: defineTool({
    summary: "Attach a saved edit to a card.",
    description:
      "Attach an existing saved video or card-news edit to a production project so future outputs stay on that card. Rejects another owner; merge its card first.",
    input: linkEditSchema,
    readOnly: false,
    lock: "editor",
    cli: { ids },
    failure: cardWrite,
    run: ({ content, editor, session }, input) => {
      session.assertWritable();
      if (editor.busy) throw new Error("BUSY");
      if (!content.linkEdit) throw new Error("UNSUPPORTED");
      return content.linkEdit(input);
    },
  }),
  reels_scan_orphan_edits: defineTool({
    summary: "Cards the editor made, with likely owners.",
    description:
      "Read-only scan for dashboard cards the video editor created on its own (title still the footage file name, not published) with candidate owner projects: folderMatch (same folder or Naver Clip shoot folder) and documentMention (a linked document names the footage). suggestedTargetId only when exactly one candidate has both. Merging is a separate reels_merge_projects call.",
    input: z.strictObject({}),
    readOnly: true,
    run: ({ content }) => {
      if (!content.scanOrphanEdits) throw new Error("UNSUPPORTED");
      return content.scanOrphanEdits();
    },
  }),
  reels_list_project_edits: defineTool({
    summary: "Saved edits and the cards that own them.",
    description:
      "List saved video/card-news edits and their owning dashboard project IDs. With limit or offset the answer is {total, nextOffset, edits} instead of the bare list.",
    input: z.strictObject(pageFields),
    readOnly: true,
    cli: { smaller: [{ limit: 100 }] },
    run: async ({ content }, input) => {
      if (!content.listEdits) throw new Error("UNSUPPORTED");
      const edits = await content.listEdits();
      if (!wantsPage(input)) return edits;
      const { items, ...rest } = pageOf(edits, input);
      return { ...rest, edits: items };
    },
  }),
  reels_get_content: defineTool({
    summary: "One card, its files and the revision.",
    description:
      "Read a production content entry, current dashboard revision and availability of linked local resources. Does not create an edit or read media contents.",
    input: z.strictObject({ projectId: z.string().min(1).max(160) }),
    readOnly: true,
    cli: { ids, positional: "projectId" },
    run: async (ports, input) => {
      const content = await ports.content.get(input.projectId);
      const progress = (await progressList(ports)).find((p) => p.projectId === input.projectId);
      return progress && content && typeof content === "object" ? { ...content, progress } : content;
    },
  }),
  reels_upsert_content: defineTool({
    summary: "Create a card or replace its content.",
    description:
      "Register or update one production entry by stable ID and current dashboard updatedAt. Resources are an explicit full replacement; omitted content fields are not accepted. Links existing media/folders/documents without copies, proxies, rendering or publication. New entries are private; existing sharing is preserved. priority is the user's working order (1 first; omit to keep, null to clear); it orders work and never marks anything done. Read list_projects and get_content before updating.",
    input: z.strictObject({
      content: contentInputSchema.describe("The whole entry, not a patch: start from project of get_content and keep the fields named here. A new id makes a new card."),
      expectedUpdatedAt: dashboardRevision,
    }),
    readOnly: false,
    // The entry may not exist yet, so get-content could be a dead end.
    failure: { state: cardSearch, revision: { ...cardSearch, field: "dashboard.updatedAt" } },
    run: ({ content, session }, input) => {
      session.assertWritable();
      return content.upsert(input.content, input.expectedUpdatedAt);
    },
  }),
  reels_set_publication: defineTool({
    summary: "Record where one card is posted.",
    description:
      "Record where one content entry is posted: set a single channel (instagram, naver-clip and blog are Rosy's accounts, youtube is Firyoon's) to planned, draft (saved on the channel but not public, e.g. a Naver blog 임시저장), scheduled (a publish time is booked; pass scheduledAt with its offset — it stays scheduled after that time until the live post is confirmed) or published with its link and the day it went live, or `none` to drop the channel. For youtube pass format `shorts` or `long` (omitted keeps the stored one; unmarked means long-form); only Shorts count toward the weekly Shorts goal. Other fields, resources and channels are untouched, so no full upsert is needed. When every targeted channel is published the entry's stage becomes published; it is never moved back. Register the channels still to come as planned first, otherwise a single live channel completes the entry. This records state only and does not post, upload or verify anything. Confirm the live post before recording published; a saved draft is draft, never published.",
    input: setPublicationSchema,
    readOnly: false,
    cli: { ids, sample: { channel: "instagram", status: "planned" } },
    failure: cardWrite,
    run: ({ content, session }, input) => {
      session.assertWritable();
      if (!content.setPublication) throw new Error("UNSUPPORTED");
      return content.setPublication(input);
    },
  }),
  reels_get_topic_board: defineTool({
    summary: "Pitches for what to make next.",
    description:
      "Read the topic-selection board: pitches for what to make next (a proven hook crossed with footage we have), picked first, then by readiness (ready, needs_edit, needs_user, hold) and rank, plus how many posts each pitched channel still needs this/next week. Dropped pitches are only counted. Read-only.",
    input: z.strictObject({}),
    readOnly: true,
    run: async (ports) => {
      const projects = (await ports.dashboard()).projects;
      const gaps = ports.planning
        ? topicGaps(weeklyGoalsView(await ports.planning.get(), projects, new Date(), await queueSignals(ports)))
        : [];
      return topicBoard(projects, gaps);
    },
  }),
  reels_get_source_board: defineTool({
    summary: "One card's ranked sources, the revision.",
    description:
      "Read one content card's source board and current dashboard revision. An absent board is null.",
    input: getSourceBoardSchema,
    readOnly: true,
    cli: { ids, positional: "projectId" },
    run: async (ports, input) => {
      const dashboard = await ports.dashboard();
      const project = dashboard.projects.find((p) => p.id === input.projectId);
      if (!project) throw new Error("CONTENT_NOT_FOUND");
      return { projectId: project.id, updatedAt: dashboard.updatedAt, board: project.sourceBoard ?? null };
    },
  }),
  reels_set_source_board: defineTool({
    summary: "Replace or remove a card's source board.",
    description:
      "Replace one card's ranked source board, or pass board: null to remove it. Use updatedAt from get_source_board as expectedUpdatedAt. The board is mirrored to mobile.",
    input: setSourceBoardSchema,
    readOnly: false,
    // null removes the board that was there.
    effects: { destructive: true },
    cli: { ids, sample: { board: `'{"title":"Example","basis":"Footage quality","updatedAt":"2026-01-01T00:00:00Z","units":[]}'` } },
    failure: {
      state: { command: "get-source-board", by: "projectId" },
      revision: { command: "get-source-board", by: "projectId", field: "updatedAt" },
    },
    run: ({ content, session }, input) => {
      session.assertWritable();
      if (!content.setSourceBoard) throw new Error("UNSUPPORTED");
      return content.setSourceBoard(input);
    },
  }),
  reels_set_pitches: defineTool({
    summary: "Replace a card's pitches.",
    description:
      "Replace one content entry's topic pitches (max 8; an empty list removes them). Each pitch: id, channel, title, hookFamily, coverHooks (two lines split by ' / ', first is the recommendation), optional captionHead, basedOn (earlier posts and the observation that made the hook worth borrowing), source (the footage and its state), optional hypothesis, effort S/M/L, readiness, asks (questions only the user can answer — research facts instead of asking), optional rank, decision, updatedAt. No local paths or credentials: the board is mirrored to the owner's mobile briefing. Script and caption prose stay in the content workspace. A new idea needs its own entry first (upsert_content, stage idea). Use dashboard.updatedAt as expectedUpdatedAt.",
    input: setPitchesSchema,
    readOnly: false,
    // An empty list deletes the pitches that were there.
    effects: { destructive: true },
    cli: { ids },
    failure: cardWrite,
    run: ({ content, session }, input) => {
      session.assertWritable();
      if (!content.setPitches) throw new Error("UNSUPPORTED");
      return content.setPitches(input);
    },
  }),
  reels_decide_pitch: defineTool({
    summary: "Record the user's decision on a pitch.",
    description:
      "Record the user's decision on one pitch: picked (chosen to make), dropped (kept for the record, off the board) or proposed (undo). Stage, channels and other pitches are untouched; register the channel as planned separately when production starts. Record only decisions the user made.",
    input: decidePitchSchema,
    readOnly: false,
    cli: { ids, sample: { decision: "picked" } },
    failure: cardWrite,
    run: ({ content, session }, input) => {
      session.assertWritable();
      if (!content.decidePitch) throw new Error("UNSUPPORTED");
      return content.decidePitch(input);
    },
  }),
});
