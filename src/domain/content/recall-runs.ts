import { isMarkdownRecall, type WorkflowRun } from "../workflow/workflow";
import { outputChannelOfRun, type ProjectProgress } from "./project-progress";

/**
 * One Markdown recall run per card for the "기억 메모 대기" list. When the card's progress (the
 * unified store's choice: its most recently updated open run) points at a recall run, that run
 * is the one shown, so the workbench edits the same draft and memo the card and the blog list
 * report. Otherwise the newest recall run of the card is shown (engine order, newest first).
 */
export function recallRunsByProject(
  runs: readonly WorkflowRun[],
  progress: ReadonlyMap<string, Pick<ProjectProgress, "runId">> = new Map(),
): WorkflowRun[] {
  const chosen = new Map<string, WorkflowRun>();
  for (const run of runs) {
    if (!isMarkdownRecall(run) || outputChannelOfRun(run) !== "blog") continue;
    const key = run.projectId ?? run.runId;
    const headline = run.projectId ? progress.get(run.projectId)?.runId : undefined;
    const current = chosen.get(key);
    if (!current || (run.runId === headline && current.runId !== headline)) chosen.set(key, run);
  }
  return [...chosen.values()];
}
