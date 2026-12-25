import { recallAppendInput } from "../../backend/workflow/markdown-recall";
import { definitionLocationInput } from "../../domain/workflow/workflow-definition";
import { mcpResult, mcpError } from "../../middleware/agent/mcp-result";
import { inputFormTools } from "../tools/input-form-tools";
import { openFollowupsInput } from "../../domain/workflow/followups";
import {
  saveExperienceInput,
  experienceMediaInput,
} from "../../domain/workflow/experience";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  createWorkflowInput,
  submitWorkflowInput,
  workflowIdInput,
  executeWorkflowInput,
  sdkJobIdInput,
  isReadOnlyWorkflowAction,
  type WorkflowAction,
} from "../../domain/workflow/workflow";

export type WorkflowCall = (action: WorkflowAction, input: unknown) => Promise<unknown>;

/**
 * Builds the workflow MCP server. `request` runs one workflow action; the desktop app
 * passes its own host-aware client so a shared server that quit is adopted and retried.
 */
export function createWorkflowMcpServer(request: WorkflowCall) {
  /** Tool handler that forwards to the workflow server and wraps the reply as an MCP result. */
  const forward =
    (action: WorkflowAction) =>
    async (input: unknown): Promise<CallToolResult> => {
      try {
        return mcpResult(await request(action, input));
      } catch (error) {
        return mcpError(error);
      }
    };
  const server = new McpServer(
    { name: "reels-workflows", version: "1.0.0" },
    {
      instructions:
        "Coordinate work performed by the current session, or explicitly execute one pending step with Codex SDK. Create/get a workflow and read its task before manual work or execute. execute returns an asynchronous job; inspect job until terminal status. Do not also submit or restart while an SDK job is running. The SDK uses saved login without a key; a configured API key takes priority with limited auth/quota fallback. Review stages must not edit tracked inputs. On STALE_INPUT use restart and review fresh inputs. ready is not published. No automatic next-step execution or publication.",
    },
  );
  for (const [
    action,
    name,
    inputSchema,
    description,
    readOnly,
  ] of inputFormTools) {
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        annotations: {
          readOnlyHint: readOnly,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      forward(action),
    );
  }
  const tools = [
    [
      "validate-definition",
      definitionLocationInput,
      'Validate a workflow definition without creating a run: definitionFile (workspace YAML or <ancestor>/workflows/*.yaml), builtinDefinition (app-owned: "blog") or sharedDefinition (by name: <nearest ancestor>/workflows/<name>.yaml, e.g. "blog", with <name>.guides.yaml beside it as the default guide), plus optional guideFile (local per-step documents/instructions/skills). Returns the normalized definition, hash, edges, the leading steps a new run would skip and which guide additions attach to which step; does not execute tools.',
    ],
    [
      "context",
      workflowIdInput,
      "Attach the current Codex session to a saved run by reading its pending task, skill/tool contracts, input hashes, outputs and exact submission IDs. Read-only; does not restart or spawn a session.",
    ],
    [
      "followups-open",
      openFollowupsInput,
      "Reconcile submitted answers and explicitly supplied additional instructions before continuing an existing draft/review. Preserves history; refuses stale tasks.",
    ],
    [
      "recall-read",
      executeWorkflowInput,
      "Read the current blog long draft and its right-hand recall note and revision. Use the author-selected run and current task.",
    ],
    [
      "recall-append",
      recallAppendInput,
      "Append author-provided speech-to-text or notes to the current blog recall panel using revision and noteLength from recall-read. Preserves existing notes; never submits, advances or publishes. Retry an uncertain delivery with the same arguments. On STALE_RECALL stop and check the note before making a new request.",
    ],
    [
      "experience-save",
      saveExperienceInput,
      "Save user-provided answers together, or submit them to unlock drafting. Never invent answers. Use expectedRevision from get.",
    ],
    [
      "experience-media",
      experienceMediaInput,
      "Read a registered question image from this workflow only.",
    ],
    [
      "capabilities",
      z.strictObject({}),
      "Read SDK availability and configured authentication priority without exposing credentials.",
    ],
    [
      "execute",
      executeWorkflowInput,
      "Explicitly run only the pending workflow step using Codex SDK. Returns an asynchronous job. No automatic next-step execution.",
    ],
    [
      "job",
      sdkJobIdInput,
      "Read SDK progress, authentication attempts, usage and result.",
    ],
    [
      "stop",
      sdkJobIdInput,
      "Cancel an active SDK job and leave the workflow task pending.",
    ],
    ["list", z.strictObject({}), "List saved workflow runs."],
    [
      "get",
      workflowIdInput,
      "Get current task, input hashes, history and status.",
    ],
    [
      "create",
      createWorkflowInput,
      'Start a saved workflow; optionally load definitionFile (workspace-relative YAML or <ancestor>/workflows/*.yaml), builtinDefinition (app-owned flow by name: "blog") or sharedDefinition (shared flow by name, e.g. "blog", the flow kept in the content workspace, not the built-in of the same name: <nearest ancestor>/workflows/<name>.yaml), an optional guideFile with local per-step documents/instructions/skills, and projectId. DSL runs are executed by the current session through declared skills/tools. Existing source files and workspace instructions are required.',
    ],
    [
      "submit",
      submitWorkflowInput,
      "Submit completed external work. Evidence paths are relative to workspace. done for work stages, pass/revise for reviews, blocked/cancel for any stage.",
    ],
    [
      "restart",
      workflowIdInput,
      "Invalidate the pending task and issue fresh input hashes; resume a blocked run or reopen a ready run for review. Does not reset revision limits.",
    ],
  ] as const;
  for (const [action, inputSchema, description] of tools) {
    server.registerTool(
      `reels_workflow_${action}`,
      {
        description,
        inputSchema,
        annotations: {
          readOnlyHint:
            action === "validate-definition" || action === "recall-read" ||
            isReadOnlyWorkflowAction(action),
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      forward(action),
    );
  }
  return server;
}
