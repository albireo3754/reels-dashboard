import { finishedBlogProjects, projectProgress } from "../../../domain/content/project-progress";
import { finishedBlogRuns } from "../../../domain/planning/weekly-goals";
import type { AgentPorts } from "./ports";

/**
 * Finished built-in blog runs for the posting queue: from the unified store's run records, or
 * before the profile is migrated from the workflow server (without it the queue uses its older rule).
 */
export async function queueSignals(ports: Pick<AgentPorts, "forms" | "runRecords">) {
  const records = await ports.runRecords?.();
  if (records) return { finishedBlogs: finishedBlogProjects(records) };
  return { finishedBlogs: finishedBlogRuns(await ports.forms?.request("list").catch(() => null)) };
}

/** Each card's derived run progress (empty before the profile is migrated). */
export async function progressList(ports: Pick<AgentPorts, "runRecords">) {
  return [...projectProgress((await ports.runRecords?.()) ?? []).values()];
}
