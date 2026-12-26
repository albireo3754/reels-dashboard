import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { surfaceText } from "../../src/agent/cli/surface";

// The snapshot is what an agent sees: help, the tool list, completion words, the answers to mistyped calls and what
// each tool says after a failure. When the change is meant, run `npm run cli:surface` and review the diff: a name
// that disappears breaks a caller. What callers outside the repository read is in cli-contract.test.ts.
test("the CLI surface is the recorded one", async () => {
  const text = await surfaceText();
  const recorded = await readFile(new URL("../fixtures/cli-surface.json", import.meta.url), "utf8");
  // By part first, so a failure names the command that changed instead of the whole file.
  const now = JSON.parse(text);
  const before = JSON.parse(recorded);
  assert.deepEqual(Object.keys(now), Object.keys(before));
  for (const part of Object.keys(before)) {
    const names = new Set([...Object.keys(before[part]), ...Object.keys(now[part])]);
    for (const name of names)
      assert.deepEqual(now[part][name], before[part][name], `${part}: ${name} (npm run cli:surface records a meant change)`);
  }
  assert.equal(text, recorded, "npm run cli:surface writes this file");
  assert.equal(await surfaceText(), text, "two runs record the same text");
});

test("no listed mistake got far enough to send or write anything", async () => {
  const { mistakes } = JSON.parse(await readFile(new URL("../fixtures/cli-surface.json", import.meta.url), "utf8"));
  for (const [command, answer] of Object.entries<any>(mistakes)) {
    // Understood after all: it printed help, an agent guide or a group's tools.
    if (answer.exitCode === 0) {
      assert.match(answer.answer, /^(help|topic [a-z-]+|group [a-z]+)$/, command);
      continue;
    }
    assert.equal(answer.ok, false, command);
    assert.ok(["not_applied", "none"].includes(answer.error.writeOutcome), command);
  }
});
