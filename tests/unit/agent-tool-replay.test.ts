import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { replay, type ToolBehaviour, type ToolCase } from "../fixtures/agent-tool-replay";

const recordedBehaviours = readFileSync(new URL("../fixtures/agent-tool-replay.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as ToolCase & ToolBehaviour);

test("each tool calls the same ports and answers as recorded", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-14T03:00:00.000Z") });
  for (const { tool, input, ...recorded } of recordedBehaviours)
    assert.deepEqual(await replay({ tool, input }), recorded, `${tool} ${JSON.stringify(input)}: if this change is meant, update its line in agent-tool-replay.jsonl`);
});
