import { mcpResult, mcpError } from "../../middleware/agent/mcp-result";
import { sharedFormTools } from "../tools/groups/forms";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { isReadOnlyWorkflowAction, type WorkflowAction } from "../../domain/workflow/workflow";
import { agentWorkflowActions } from "./actions";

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
  for (const [name, tool] of Object.entries(sharedFormTools)) {
    server.registerTool(
      name,
      {
        description: tool.description,
        inputSchema: tool.input,
        annotations: {
          readOnlyHint: tool.readOnly,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      forward(tool.action),
    );
  }
  for (const [action, inputSchema, description] of agentWorkflowActions) {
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
