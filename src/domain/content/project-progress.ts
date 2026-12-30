import type { Project } from "./project";
import { publicationChannels } from "./publications";
import {
  isReviewStage,
  runStatusLabels,
  workflowStepLabel,
  type WorkflowRun,
  type WorkflowStage,
} from "../workflow/workflow";
import { finishedBlogDefinitionIds } from "../workflow/workflow-definition";
import { channelOfTarget } from "../workflow/output-targets";

/**
 * Channels a card can produce. The publication channels keep their meaning (`instagram` is the
 * reel); `card-news` has no posting record yet but can own work.
 */
export const outputChannels = [...publicationChannels, "card-news"] as const;
export type OutputChannel = (typeof outputChannels)[number];

/** What a waiting run is waiting for. */
export type RunWaitingOn = "input" | "review" | "task" | "adopt";
export const runWaitingLabels: Record<RunWaitingOn, string> = {
  input: "입력 대기",
  review: "검토 대기",
  task: "작업 대기",
  adopt: "기존 결과 확인 중",
};

/**
 * The public record of one workflow run in the unified store. The workflow runtime is its only
 * writer; everything else reads it. `projectId`/`channel` are null only for runs the migration
 * could not tie to a card (and runs whose card was deleted).
 */
export interface RunRecord {
  runId: string;
  projectId: string | null;
  channel: OutputChannel | null;
  origin: "runtime" | "migration";
  title: string;
  /** `builtin:<name>`, the definition file as given, or null for the legacy fixed stages. */
  definition: string | null;
  /** The `id` of the definition stored in the run (`blog`; `blog-v3` on older runs), whatever file it came from. */
  definitionId: string | null;
  definitionTitle: string | null;
  status: WorkflowRun["status"];
  stage: WorkflowStage;
  stepId: string | null;
  stepTitle: string | null;
  waitingOn: RunWaitingOn | null;
  blockedReason: string | null;
  workspace: string;
  createdAt: string;
  updatedAt: string;
}

/** The fields of a RunRecord that come from the run itself (the store adds ownership and times). */
export type RunFacts = Omit<
  RunRecord,
  "projectId" | "channel" | "origin" | "createdAt" | "updatedAt"
>;

/** The channel of the run's target. Runs from before targets existed all wrote a blog post. */
export const outputChannelOfRun = (run: Pick<WorkflowRun, "target">): OutputChannel =>
  run.target ? channelOfTarget(run.target) : "blog";

export function waitingOnOf(run: Pick<WorkflowRun, "status" | "task">): RunWaitingOn | null {
  if (run.status !== "waiting" || !run.task) return null;
  if (run.task.adopt) return "adopt";
  if (run.task.step?.kind === "input" || run.task.stage === "experience") return "input";
  if (isReviewStage(run.task.stage)) return "review";
  return "task";
}

export function runFactsOf(run: WorkflowRun): RunFacts {
  const definition = run.builtinDefinition
    ? `builtin:${run.builtinDefinition}`
    : (run.definition?.file ?? run.definitionFile ?? null);
  return {
    runId: run.runId,
    title: run.title,
    definition,
    definitionId: run.definition?.definition.id ?? null,
    definitionTitle: run.definition?.definition.title ?? null,
    status: run.status,
    stage: run.stage,
    stepId: run.stepId ?? null,
    stepTitle: workflowStepLabel(run) ?? null,
    waitingOn: waitingOnOf(run),
    blockedReason: run.blockedReason ?? null,
    workspace: run.workspace,
  };
}

/** A card's work in progress, derived from its runs. Never written back to the card. */
export interface ProjectProgress {
  projectId: string;
  runId: string;
  runTitle: string;
  channel: OutputChannel;
  definition: string | null;
  definitionTitle: string | null;
  status: WorkflowRun["status"];
  stepId: string | null;
  stepTitle: string | null;
  waitingOn: RunWaitingOn | null;
  blockedReason: string | null;
  updatedAt: string;
  /** Runs of this card that are still open (waiting or blocked). */
  openRuns: number;
  /** One line for a card: definition · step · why it waits. */
  summary: string;
}

/** A run waiting for the writer's recall note: the blog tab's recall workbench opens it. */
export const waitsForRecall = (run: Pick<ProjectProgress, "status" | "stepId">) =>
  run.status === "waiting" && run.stepId === "recall";

/** A published channel's run remains in history and no longer describes current production. */
export function currentRunProgress(project: Pick<Project, "publications">, run?: ProjectProgress) {
  return run && !project.publications?.some(p => p.channel === run.channel && p.status === "published") ? run : undefined;
}

const isOpen = (r: Pick<RunRecord, "status">) => r.status === "waiting" || r.status === "blocked";

/**
 * The run a card shows: the most recently updated open run, else the most recently updated
 * finished one, else the most recently cancelled one.
 */
function headline(runs: readonly RunRecord[]) {
  const latest = (list: readonly RunRecord[]) =>
    [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.runId.localeCompare(a.runId))[0];
  return latest(runs.filter(isOpen)) ?? latest(runs.filter((r) => r.status === "ready")) ?? latest(runs);
}

/** Runs made before 2026-12-25 store the flow's old title, "블로그 v3 · …"; show its current name. */
const flowName = (title: string) => title.split(" · ")[0].replace(/^블로그 v3$/, "블로그");

export function progressSummary(r: Pick<RunRecord, "definitionTitle" | "stepTitle" | "status" | "waitingOn" | "blockedReason">) {
  const why =
    r.status === "waiting" && r.waitingOn
      ? runWaitingLabels[r.waitingOn]
      : r.status === "blocked" && r.blockedReason
        ? `${runStatusLabels.blocked}: ${r.blockedReason}`
        : runStatusLabels[r.status];
  return [r.definitionTitle ? flowName(r.definitionTitle) : "워크플로", r.stepTitle, why]
    .filter(Boolean)
    .join(" · ");
}

/** Per-card progress from the run records. Cards without runs are absent. */
export function projectProgress(runs: readonly RunRecord[]): Map<string, ProjectProgress> {
  const byProject = new Map<string, RunRecord[]>();
  for (const run of runs)
    if (run.projectId && run.channel) byProject.set(run.projectId, [...(byProject.get(run.projectId) ?? []), run]);
  const result = new Map<string, ProjectProgress>();
  for (const [projectId, list] of byProject) {
    const r = headline(list)!;
    result.set(projectId, {
      projectId,
      runId: r.runId,
      runTitle: r.title,
      channel: r.channel!,
      definition: r.definition,
      definitionTitle: r.definitionTitle,
      status: r.status,
      stepId: r.stepId,
      stepTitle: r.stepTitle,
      waitingOn: r.waitingOn,
      blockedReason: r.blockedReason,
      updatedAt: r.updatedAt,
      openRuns: list.filter(isOpen).length,
      summary: progressSummary(r),
    });
  }
  return result;
}

/** What the desktop app hands the renderer: derived progress per card and finished blog cards. */
export interface ProgressSnapshot {
  progress: ProjectProgress[];
  finishedBlogs: string[];
}

export const progressSnapshot = (runs: readonly RunRecord[]): ProgressSnapshot => ({
  progress: [...projectProgress(runs).values()],
  finishedBlogs: [...finishedBlogProjects(runs)],
});

/** Cards whose blog run finished (`ready`), from store records. Same rule as finishedBlogRuns: the definition id. */
export const finishedBlogProjects = (runs: readonly RunRecord[]) =>
  new Set(
    runs.flatMap((r) =>
      r.projectId && r.channel === "blog" && r.status === "ready" &&
      r.definitionId !== null && finishedBlogDefinitionIds.includes(r.definitionId)
        ? [r.projectId]
        : [],
    ),
  );
