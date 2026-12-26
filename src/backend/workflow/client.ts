import {
  STALE_WORKFLOW_SERVER_MESSAGE,
  workflowEndpoint,
  workflowFetchInit,
  type WorkflowAction,
} from "../../domain/workflow/workflow";
import { finishedBlogRuns } from "../../domain/planning/weekly-goals";
import { finishedBlogProjects } from "../../domain/content/project-progress";
import { profileStore } from "../storage/unified-store";

/** The server answered and refused the request. After any other error it may have done the work, or never got it. */
export class WorkflowRefused extends Error {}

export const defaultWorkflowUrl = "http://127.0.0.1:4318";
/** Requests carry local paths and drafts, so they go to this Mac only. */
export function workflowServerUrl(base: string) {
  const url = new URL(base);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    url.username ||
    url.password
  )
    throw new Error("Workflow server must use loopback HTTP");
  return url;
}

export async function workflowRequest(
  action: WorkflowAction,
  input: unknown = {},
  base = process.env.REELS_WORKFLOW_URL ?? defaultWorkflowUrl,
  signal?: AbortSignal,
) {
  const url = workflowServerUrl(base);
  const result = await fetch(
    new URL(workflowEndpoint(action, input), url),
    { ...workflowFetchInit(action, input), signal },
  );
  const data = await result.json();
  // An older server rejects actions added since it started; say so instead of the raw route error.
  if (result.status === 404 && data.error === "Unknown workflow action")
    throw new WorkflowRefused(STALE_WORKFLOW_SERVER_MESSAGE);
  if (!result.ok) throw new WorkflowRefused(data.error ?? "Workflow request failed");
  return data;
}

/**
 * Projects whose built-in blog run finished, for the posting queue. With the unified store
 * (`profile` migrated) they come from its run records and need no server. Otherwise they are read
 * from the local workflow server; empty when it is not running or slow, and the queue then keeps
 * its older rule (Naver drafts only).
 */
export async function finishedBlogsFromServer(timeoutMs = 1500, profile?: string): Promise<Set<string>> {
  const store = profile ? profileStore(profile) : undefined;
  if (store) return finishedBlogProjects(store.runs());
  try {
    return finishedBlogRuns(await workflowRequest("list", {}, undefined, AbortSignal.timeout(timeoutMs)));
  } catch {
    return new Set();
  }
}
