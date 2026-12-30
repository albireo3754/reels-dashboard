import type { WorkflowRun } from "./workflow";

/** Enough to tell runs apart and see where each one stands. A run with its definition and guide is some 100,000 characters. */
export function runSummary(run: WorkflowRun) {
  const { definition, execution } = run;
  return {
    runId: run.runId,
    title: run.title,
    ...(run.projectId === undefined ? {} : { projectId: run.projectId }),
    ...(run.target === undefined ? {} : { target: run.target }),
    workspace: run.workspace,
    status: run.status,
    ...(definition ? { definition: definition.definition.id } : {}),
    step: run.stepId ?? run.stage,
    ...(run.history.length ? { lastResultAt: run.history.at(-1)!.at } : {}),
    // The one place to find a job again whose start was not answered.
    ...(execution?.status === "running" ? { runningJobId: execution.id } : {}),
  };
}
