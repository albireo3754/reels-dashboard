import type { Dashboard } from "../../src/domain/content/project";
import { mobileMonitor } from "../../src/domain/briefing/mobile-monitor";
import { PlanningStore } from "../../src/backend/planning/planning-store";
import { AutopilotStore, processAlive, processStartTime } from "../../src/backend/autopilot/autopilot-store";
import { finishedBlogsFromServer } from "../../src/backend/workflow/client";
import type { WeeklyGoalsView } from "../../src/domain/planning/weekly-goals";
export async function readMonitor(dashboard: Dashboard, root: string, goals: WeeklyGoalsView) {
  const store = new AutopilotStore(root);
  const [planning, state, config, finishedBlogs] = await Promise.all([new PlanningStore(root).get(), store.readState(), store.readConfig(), finishedBlogsFromServer(undefined, root)]);
  return mobileMonitor(dashboard, planning, state, config, new Date(goals.queue.now), { isAlive: processAlive, startedAt: processStartTime }, { finishedBlogs }, goals);
}


import { publicWorkflowProgress, workflowProgressLabel } from "../../packages/briefing/model";
import { currentRunProgress, type ProjectProgress } from "../../src/domain/content/project-progress";

export function mobileWorkflows(rows: readonly ProjectProgress[] | undefined, projects: Dashboard["projects"]) {
  const cards = new Map(projects.map(project => [project.id, project]));
  return new Map((rows ?? []).flatMap((entry) => {
    const card = cards.get(entry.projectId);
    if (!card || !currentRunProgress(card, entry)) return [];
    const progress = publicWorkflowProgress(entry);
    return progress ? [[entry.projectId, { progress, label: workflowProgressLabel(progress) }]] as const : [];
  }));
}
