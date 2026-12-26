import type { ToolFailure } from "./tool";

/** What to read after a failed call, for the objects that several tool groups write. */

/** Cards and editing projects, short enough to read whole. */
export const projectSummary = "list-projects --view summary";

/** An editing project; its own `updatedAt` is the revision. */
export const editorProjectWrite = {
  state: { command: "get-project", by: "projectId" },
  revision: { command: "get-project", by: "projectId", field: "updatedAt" },
} satisfies ToolFailure;

/** A content card. The revision is the dashboard's, which `get-content` returns without the whole board. */
export const cardWrite = {
  state: { command: "get-content", by: "projectId" },
  revision: { command: "get-content", by: "projectId", field: "updatedAt" },
} satisfies ToolFailure;
