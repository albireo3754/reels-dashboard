import { test } from "node:test";
import assert from "node:assert/strict";
import type { WorkflowRun } from "../../src/domain/workflow/workflow";
import { recallRunsByProject } from "../../src/domain/content/recall-runs";

const recall = (runId: string, projectId?: string): WorkflowRun =>
  ({
    runId, projectId, title: runId, status: "waiting",
    task: { taskId: `${runId}:1`, step: { id: "recall", kind: "task", inputs: ["drafts/long.markup.md"], outputs: ["context/recall-submitted.md"] } },
  }) as unknown as WorkflowRun;

test("round 2 B-1: the recall workbench opens the run the card's progress names", () => {
  const newestCreatedFirst = [recall("newer-created", "a"), recall("older-created", "a"), recall("solo", "b")];
  const shownRunIds = (progress?: Map<string, { runId: string }>) => recallRunsByProject(newestCreatedFirst, progress).map((r) => r.runId);
  const progressOnOlderRun = new Map([["a", { runId: "older-created" }]]);
  const progressOnNonRecallRun = new Map([["a", { runId: "other" }]]);
  const newestRunOfEachCard = ["newer-created", "solo"];
  assert.deepEqual(shownRunIds(progressOnOlderRun), ["older-created", "solo"]);
  assert.deepEqual(shownRunIds(), newestRunOfEachCard);
  assert.deepEqual(shownRunIds(progressOnNonRecallRun), newestRunOfEachCard);
  const notRecall = { ...recall("x", "c"), status: "ready" } as WorkflowRun;
  assert.deepEqual(recallRunsByProject([notRecall]), []);
});
