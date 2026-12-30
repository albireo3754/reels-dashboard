// The workflow actions agents get, with their input and description. The workflow MCP server registers each as a tool
// and `reels workflow` has the same ones. The shared forms are tools of their own (tools/groups/forms.ts).
import { z } from "zod";
import { recallAppendInput } from "../../backend/workflow/markdown-recall";
import { experienceMediaInput, saveExperienceInput } from "../../domain/workflow/experience";
import { openFollowupsInput } from "../../domain/workflow/followups";
import {
  createWorkflowInput,
  executeWorkflowInput,
  sdkJobIdInput,
  submitWorkflowInput,
  workflowIdInput,
} from "../../domain/workflow/workflow";
import { definitionLocationInput } from "../../domain/workflow/workflow-definition";

export const agentWorkflowActions = [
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
    'Start a saved workflow; optionally load definitionFile (workspace-relative YAML or <ancestor>/workflows/*.yaml), builtinDefinition (app-owned flow by name: "blog") or sharedDefinition (shared flow by name, e.g. "blog", the flow kept in the content workspace, not the built-in of the same name: <nearest ancestor>/workflows/<name>.yaml), an optional guideFile with local per-step documents/instructions/skills, projectId, and target (the account and channel the run makes, required unless the definition names it; it labels the card). DSL runs are executed by the current session through declared skills/tools. Existing source files and workspace instructions are required.',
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
export type AgentWorkflowAction = (typeof agentWorkflowActions)[number][0];
