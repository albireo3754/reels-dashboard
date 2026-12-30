// What `reels workflow` reports when the workflow server refuses a request, or gives no answer to one.
import { WorkflowRefused } from "../../backend/workflow/client";
import { STALE_WORKFLOW_SERVER_MESSAGE } from "../../domain/workflow/workflow";
import { outputTargetList } from "../../domain/workflow/output-targets";
import type { ErrorKind } from "../../shared/lib/error-kind";
import { errorMessage } from "../../shared/lib/errors";
import { errorKind, projectSummary } from "../tools";
import type { AgentWorkflowAction } from "../workflow/actions";
import { CliError, exitCodes, ruleOf, type ErrorDetails, type Guidance } from "./outcome";
import { shellArg } from "./tool-command";

type Input = Record<string, unknown>;
export type WorkflowRequest = { action: AgentWorkflowAction; input: Input; readOnly: boolean; url: string };

export const listRuns = "reels workflow list";
export const readContext = (runId: unknown) => `reels workflow context ${shellArg(runId)}`;

/**
 * The codes the server gives before it changes anything, checked where each is thrown. `STALE_*` and `*_BUSY` belong
 * here by their name. Any other code can follow a recorded result, for example when the next step cannot start.
 */
const refusals: Record<string, ErrorKind> = {
  DEFINITION: "invalid",
  SHARED_DEFINITION: "invalid",
  GUIDE: "invalid",
  DSL_INPUT: "invalid",
  FORM_BOUND: "invalid",
  PROJECT_REQUIRED: "invalid",
  TARGET_REQUIRED: "invalid",
  TARGET_MISMATCH: "invalid",
  PROJECT_NOT_FOUND: "not_found",
  RUN_NOT_FOUND: "not_found",
  JOB_NOT_FOUND: "not_found",
  MISSING_OUTPUT: "invalid",
  EXPERIENCE_FORM_REQUIRED: "invalid",
  FOLLOWUP_MANIFEST_REQUIRED: "invalid",
  MEDIA_INVENTORY_REQUIRED: "invalid",
  MEDIA_PLAN_REQUIRED: "invalid",
  MEDIA_PLAN_INVENTORY: "invalid",
  MEDIA_PLAN_COVERAGE: "invalid",
  USER_INPUT_REQUIRED: "unavailable",
  SESSION_WORK_REQUIRED: "unavailable",
};
/** Submitted answers are saved first and the run moves on after that, so only these say that nothing was saved. */
const answersRefused = ["RUN_NOT_FOUND", "STALE_TASK", "STALE_FORM", "SDK_BUSY"];
/** What the server says without a code when an id names nothing. */
const missing: Record<string, string> = {
  "Unknown workflow run": "RUN_NOT_FOUND",
  "Unknown SDK job": "JOB_NOT_FOUND",
};

/** The read that shows whether a write arrived. */
function stateRead(action: AgentWorkflowAction, { runId, taskId, jobId, projectId }: Input) {
  if (action === "recall-append" || action === "recall-read")
    return `reels workflow recall-read --input ${shellArg(JSON.stringify({ runId, taskId }))}`;
  if (runId !== undefined) return readContext(runId);
  if (jobId !== undefined) return `reels workflow job ${shellArg(jobId)}`;
  return projectId === undefined ? listRuns : `${listRuns} --project-id ${shellArg(projectId)}`;
}

/** How a request reads once it was sent and no answer came. */
export function unanswered({ action, input, readOnly }: Omit<WorkflowRequest, "url">): ErrorDetails {
  if (readOnly) return { retry: "safe" };
  return {
    retry: "inspect_first",
    writeOutcome: "unknown",
    next: [stateRead(action, input)],
    hint: [
      "The workflow server may still apply this write. Check its state before repeating it.",
      ...(action === "recall-append" ? ["The same recall-append with the same input adds the text only once."] : []),
    ].join(" "),
  };
}

/** Where a real id is, by the input field that takes it. */
export const idGuidance: Record<string, Guidance> = {
  runId: { next: [listRuns], hint: "A run id is .data.runs[].runId; --project-id <card> lists the runs of one card." },
  jobId: {
    next: [listRuns],
    hint: "A job id is .data.id of reels workflow execute, or .data.execution.id of reels workflow get <runId>. While it runs, the list has it as runningJobId.",
  },
  projectId: { next: [`reels ${projectSummary}`], hint: "projectId is a content card id: .data.dashboard.projects[].id." },
};

function advice(code: string, action: AgentWorkflowAction, input: Input): Guidance {
  const context = { next: [stateRead("context", input)] };
  switch (code) {
    case "RUN_NOT_FOUND":
      return idGuidance.runId;
    case "JOB_NOT_FOUND":
      return idGuidance.jobId;
    case "PROJECT_REQUIRED":
    case "PROJECT_NOT_FOUND":
      return idGuidance.projectId;
    case "TARGET_REQUIRED":
    case "TARGET_MISMATCH":
      return { hint: `target says what the run makes: ${outputTargetList}. Never pick one that belongs to another account.` };
    case "STALE_TASK":
      return { ...context, hint: "The run is at another task now. Read it, and use its .data.submit.taskId only if your work is for that task." };
    case "STALE_INPUT":
      return {
        ...context,
        hint: "Tracked files changed after the task was issued. Read them again; reels workflow restart <runId> then issues a new task for them.",
      };
    case "STALE_RECALL":
      return { next: [stateRead(action, input)], hint: "Check the note first. A new recall-append needs its revision and noteLength." };
    case "STALE_FORM":
      return { ...context, hint: "Use .data.revision of reels form-get --form-id <.data.formId> as expectedRevision." };
    case "SDK_BUSY":
      return { next: [listRuns], hint: "A Codex job runs this step: runningJobId in the list. reels workflow job <jobId> reads it." };
    case "USER_INPUT_REQUIRED":
      return { ...context, hint: "The user answers the form .data.formId; reels form-open shows it. Never answer for the user." };
    default:
      return {};
  }
}

/** The server read the request and said no. */
function refused(text: string, { action, input, readOnly }: WorkflowRequest) {
  if (text === STALE_WORKFLOW_SERVER_MESSAGE)
    return new CliError("UNSUPPORTED", text, { hint: "The running workflow server is older than this CLI: restart the app, or the server started by hand." });
  const [, named, rest] = /^([A-Z][A-Z0-9_]+):\s*(.+)$/s.exec(text) ?? [];
  const code = named ?? missing[text];
  if (rest?.startsWith("ALREADY_RECORDED"))
    return new CliError(code, rest, {
      exitCode: exitCodes.conflict,
      retry: "no",
      writeOutcome: "applied",
      next: [stateRead(action, input)],
    });
  const kind = code && (action !== "experience-save" || answersRefused.includes(code)) ? (refusals[code] ?? errorKind(code)) : undefined;
  if (kind) return new CliError(code, rest ?? text, { ...ruleOf(kind, readOnly), ...advice(code, action, input) });
  return new CliError(code ?? "TOOL_ERROR", rest ?? text, {
    exitCode: exitCodes.toolError,
    retry: readOnly ? "no" : "inspect_first",
    writeOutcome: "unknown",
    ...(readOnly
      ? {}
      : { next: [stateRead(action, input)], hint: "This error does not say whether part of the write was applied. Check the state before repeating it." }),
  });
}

/** What the CLI reports for an error of one request. */
export function workflowFailure(error: unknown, request: WorkflowRequest) {
  if (error instanceof WorkflowRefused) return refused(error.message, request);
  if ((error as { cause?: { code?: unknown } } | null)?.cause?.code === "ECONNREFUSED")
    return new CliError("WORKFLOW_OFFLINE", `No workflow server answers at ${request.url}.`, {
      next: ["reels status"],
      hint: "Open Reels Dashboard, which runs the server; this CLI never launches it. Without the app, npm run start:server in the repository runs one. REELS_WORKFLOW_URL selects a server at another port.",
    });
  if ((error as Error | null)?.name === "TimeoutError") return new CliError("REQUEST_TIMEOUT", "The workflow server did not answer in time.");
  if (error instanceof SyntaxError) return new CliError("RESPONSE_INVALID", `The answer from ${request.url} is not JSON.`);
  return new CliError("CONNECTION_LOST", `The connection to ${request.url} ended without an answer: ${errorMessage(error)}`);
}
