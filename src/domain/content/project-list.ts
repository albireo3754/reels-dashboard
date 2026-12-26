import { z } from "zod";
import { pageFields, pageOf, wantsPage } from "../../shared/lib/page";
import type { Dashboard, Project } from "./project";
import { currentRunProgress, type ProjectProgress } from "./project-progress";
import { compareProductionPriority, projectState, type ProjectStateView } from "./project-state";

const summaryCards = 100;
const latest = 10;
const progressLength = 120;

export const projectListInput = z.strictObject({
  view: z
    .enum(["summary", "full"])
    .optional()
    .describe("summary: what tells cards apart and where they stand, for finding and judging. full: every stored field. Omitted means summary."),
  query: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Only cards and editing projects whose id or title has this text. Case does not matter."),
  limit: pageFields.limit.describe(`At most this many cards. Omitted: ${summaryCards} in a summary, all in full.`),
  offset: pageFields.offset.describe("Cards to skip; dashboard.nextOffset of the summary before."),
});
export type ProjectListInput = z.infer<typeof projectListInput>;

type Edit = { id: string; name: string; updatedAt: string };
type Reel = { captionHead: string };
type Lists<Reels> = {
  instagramReels: Reels;
  editorProjects: readonly Edit[];
  dashboard: Dashboard;
  projectProgress: readonly ProjectProgress[];
};

/** macOS file names and typed text can spell the same Korean word in two Unicode forms. */
const folded = (text: string) => text.normalize("NFC").toLowerCase();
function matcher(query: string | undefined) {
  if (query === undefined) return () => true;
  const wanted = folded(query);
  return (...texts: string[]) => texts.some((text) => folded(text).includes(wanted));
}

/** Every stored field, for a caller that asks for it. Without a query or a page this is everything, in the stored order. */
export function fullProjectList<Reels>(lists: Lists<Reels>, input: ProjectListInput, now: Date) {
  const { dashboard, editorProjects, projectProgress } = lists;
  const matches = matcher(input.query);
  const projects = pageOf(dashboard.projects.filter(({ id, title }) => matches(id, title)), input).items;
  const all = input.query === undefined && !wantsPage(input);
  const shown = new Set(projects.map(({ id }) => id));
  return {
    instagramReels: lists.instagramReels,
    editorProjects: editorProjects.filter(({ id, name }) => matches(id, name)),
    dashboard: { ...dashboard, projects },
    projectStates: projects.map((project) => projectState(project, now)),
    projectStatesAt: now.toISOString(),
    // Derived from workflow runs; never stored on the card.
    projectProgress: all ? projectProgress : projectProgress.filter(({ projectId }) => shown.has(projectId)),
  };
}

const oneLine = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > progressLength ? `${line.slice(0, progressLength - 1)}…` : line;
};

/** Where one card stands. A field is there only when it says something. */
function summaryCard(project: Project, view: ProjectStateView, run: ProjectProgress | undefined) {
  const open = currentRunProgress(project, run);
  return {
    id: project.id,
    title: project.title,
    stage: project.stage,
    state: view.state,
    ...(view.kind === "operation" ? { kind: view.kind } : {}),
    ...(project.priority !== undefined ? { priority: project.priority } : {}),
    ...(view.needsUserReview ? { needsUserReview: true } : {}),
    ...(view.scheduledPast.length ? { scheduledPast: view.scheduledPast } : {}),
    ...(project.publications?.length
      ? { channels: Object.fromEntries(project.publications.map(({ channel, status }) => [channel, status])) }
      : {}),
    ...(open?.openRuns ? { progress: oneLine(open.summary) } : {}),
  };
}

/**
 * Enough to find a card, judge where it stands and write with the current revision. What is left out is counted. The
 * cards that still need work come first, so the first page is the one to read. `view` is how a reader that needs every
 * field, such as the mobile bridge, notices that it got a summary.
 */
export function projectListSummary<Item extends Reel, Reels extends { items: readonly Item[] }>(
  { instagramReels, editorProjects, dashboard, projectProgress }: Lists<Reels>,
  input: ProjectListInput,
  now: Date,
) {
  const matches = matcher(input.query);
  const runs = new Map(projectProgress.map((run) => [run.projectId, run]));
  const cards = dashboard.projects
    .filter(({ id, title }) => matches(id, title))
    .map((project) => ({ project, view: projectState(project, now) }))
    .sort(
      (a, b) =>
        compareProductionPriority(a.project, b.project, a.view.state, b.view.state) ||
        b.project.date.localeCompare(a.project.date) ||
        a.project.id.localeCompare(b.project.id),
    );
  const { items, total, nextOffset } = pageOf(cards, { limit: input.limit ?? summaryCards, offset: input.offset });
  const edits = editorProjects
    .filter(({ id, name }) => matches(id, name))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return {
    view: "summary" as const,
    dashboard: {
      updatedAt: dashboard.updatedAt,
      total,
      nextOffset,
      projects: items.map(({ project, view }) => summaryCard(project, view, runs.get(project.id))),
    },
    projectStatesAt: now.toISOString(),
    editorProjectsTotal: edits.length,
    editorProjects: edits.slice(0, latest).map(({ id, name, updatedAt }) => ({ id, name, updatedAt })),
    instagramReels: {
      ...instagramReels,
      items: instagramReels.items.slice(0, latest).map(({ captionHead: _, ...reel }) => reel),
    },
  };
}
