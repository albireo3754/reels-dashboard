import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { replay, type ToolBehaviour, type ToolCase } from "../fixtures/agent-tool-replay";

// Recorded from the single dispatch switch, the lock table and the CLI guidance lists before they became tool
// records: for each input, which ports a tool calls and in what order, its answer or error with unsaved edits, a busy
// editor or a missing port, its lock, and the command that reads its state. One line per case; when a tool is meant
// to behave differently, change its line.
const cases = readFileSync(new URL("../fixtures/agent-tool-replay.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as ToolCase & ToolBehaviour);

test("each tool calls the same ports and answers as recorded", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-14T03:00:00.000Z") });
  for (const { tool, input, ...recorded } of cases)
    assert.deepEqual(await replay({ tool, input }), recorded, `${tool} ${JSON.stringify(input)}`);
});
