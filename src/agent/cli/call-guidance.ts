// What an agent can read next after a failed tool call, filled in from the input it sent.
import { z } from "zod";
import { toolDefinitions, type ToolName, type ToolRecord } from "../tools";
import type { ErrorDetails, Guidance } from "./outcome";
import { openApp } from "./status";
import { propertyFlag, shellArg, toolFlags } from "./tool-command";

type Input = Record<string, any>;

/** The read that shows what a write touched, filled in from the input it sent. */
export function stateRead(tool: ToolName, input: Input) {
  const { failure = {} }: ToolRecord = toolDefinitions[tool];
  const { state, list = "status" } = failure;
  if (state && !state.by) return `reels ${state.command}`;
  if (state?.by && input[state.by])
    return `reels ${state.command} --${propertyFlag(state.by)} ${shellArg(input[state.by])}`;
  if (input.jobId)
    return `reels get-render-job --job-id ${shellArg(input.jobId)}`;
  if (input.formId) return `reels form-get --form-id ${shellArg(input.formId)}`;
  const id = input.projectId ?? input.reuse?.projectId;
  if (id === undefined) return `reels ${list}`;
  // Editing tools take a uuid and content tools a dashboard id; the two are not interchangeable.
  const editing =
    input.reuse ||
    toolFlags(tool).some(
      ({ property, format }) => property === "projectId" && format === "uuid",
    );
  return `reels ${editing ? "get-project" : "get-content"} --project-id ${shellArg(id)}`;
}

/** How a call reads once it was sent and no answer came: a read can be repeated, a write has to be looked up. */
export const inFlight = (tool: ToolName, input: Input): ErrorDetails =>
  toolDefinitions[tool].readOnly
    ? { retry: "safe" }
    : {
        retry: "inspect_first",
        writeOutcome: "unknown",
        next: [stateRead(tool, input)],
        hint: "The app may still apply this write. Check its state before repeating it.",
      };

/** What an agent can do next, filled in from the input it just sent. */
export function guidance(code: string, input: Input, tool: ToolName): Guidance {
  if (code === "STALE_PROJECT") {
    const id = input.projectId ?? input.reuse?.projectId;
    return {
      next: [
        id
          ? `reels get-project --project-id ${shellArg(id)}`
          : "reels list-projects",
      ],
    };
  }
  if (code === "STALE_DASHBOARD")
    return {
      next: ["reels list-projects"],
      hint: "Use .data.dashboard.updatedAt as expectedUpdatedAt.",
    };
  if (code === "CONTEXT_REVISION_REQUIRED" || /^STALE_/.test(code)) {
    const read = stateRead(tool, input);
    return {
      next: [read],
      ...(/ (form-get|search-analysis) /.test(read)
        ? { hint: "Use .data.revision as expectedRevision." }
        : {}),
    };
  }
  if (code === "JOB_NOT_FOUND" || code === "COPY_NOT_FOUND")
    return { next: ["reels get-app-state"] };
  if (code === "RENDER_JOB_NOT_FOUND") return { next: ["reels status"] };
  if (code === "APP_OFFLINE") return { next: ["reels status"], hint: openApp };
  if (code === "UNKNOWN_TOOL")
    return {
      hint: "Rebuild and restart Reels Dashboard; the running app predates this tool.",
    };
  return {};
}

/** Where a malformed id usually came from, by the flag that rejected it. */
const idSources: Record<string, Guidance> = {
  projectId: {
    next: ["reels list-projects"],
    hint: "This flag takes an editing project id: .data.editorProjects[].id, not a dashboard id.",
  },
  jobId: { next: ["reels status"] },
  copyId: {
    next: ["reels get-app-state"],
    hint: "Use a copyId from icloudDownloads.copies.",
  },
  formId: { next: ["reels forms-list"] },
};
export function idGuidance(name: ToolName, issues: readonly z.core.$ZodIssue[]) {
  const flag = toolFlags(name).find(
    ({ property, format }) =>
      format === "uuid" &&
      issues.some(({ path }) => path.length === 1 && path[0] === property),
  );
  return flag ? idSources[flag.property] : undefined;
}
