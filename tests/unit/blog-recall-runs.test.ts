import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkflowRun } from "../../src/domain/workflow/workflow";
import { recallRunsByProject } from "../../src/frontend/features/blog-workspace/model/recall-runs";

const recall = (runId: string, projectId?: string): WorkflowRun =>
  ({
    runId, projectId, title: runId, status: "waiting",
    task: { taskId: `${runId}:1`, step: { id: "recall", kind: "task", inputs: ["drafts/long.markup.md"], outputs: ["context/recall-submitted.md"] } },
  }) as unknown as WorkflowRun;

test("round 2 B-1: the recall workbench opens the run the card's progress names", () => {
  // Engine order is newest-created first; the older run was restarted and moved last.
  const runs = [recall("newer-created", "a"), recall("older-created", "a"), recall("solo", "b")];
  const progress = new Map([["a", { runId: "older-created" }]]);
  assert.deepEqual(recallRunsByProject(runs, progress).map((r) => r.runId), ["older-created", "solo"]);
  // Without progress (before migration) the newest recall run of each card is shown.
  assert.deepEqual(recallRunsByProject(runs).map((r) => r.runId), ["newer-created", "solo"]);
  // Progress naming a non-recall run leaves the newest recall run.
  assert.deepEqual(recallRunsByProject(runs, new Map([["a", { runId: "other" }]])).map((r) => r.runId), ["newer-created", "solo"]);
  // Runs that are not a Markdown recall are not listed.
  const notRecall = { ...recall("x", "c"), status: "ready" } as WorkflowRun;
  assert.deepEqual(recallRunsByProject([notRecall]), []);
});
