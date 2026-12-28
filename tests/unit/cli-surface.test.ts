import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { surfaceText } from "../../src/agent/cli/surface";

type Surface = Record<string, Record<string, unknown>>;
function assertEveryNameMatches(now: Surface, before: Surface) {
  assert.deepEqual(Object.keys(now), Object.keys(before));
  for (const part of Object.keys(before)) {
    const names = new Set([...Object.keys(before[part]), ...Object.keys(now[part])]);
    for (const name of names)
      assert.deepEqual(now[part][name], before[part][name], `${part}: ${name} (npm run cli:surface records a meant change)`);
  }
}

test("the CLI surface is the recorded one", async () => {
  const text = await surfaceText();
  const recorded = await readFile(new URL("../fixtures/cli-surface.json", import.meta.url), "utf8");
  assertEveryNameMatches(JSON.parse(text), JSON.parse(recorded));
  assert.equal(text, recorded, "npm run cli:surface writes this file");
  assert.equal(await surfaceText(), text, "two runs record the same text");
});

test("no listed mistake got far enough to send or write anything", async () => {
  const { mistakes } = JSON.parse(await readFile(new URL("../fixtures/cli-surface.json", import.meta.url), "utf8"));
  for (const [command, answer] of Object.entries<any>(mistakes)) {
    const understoodAfterAll = answer.exitCode === 0;
    if (understoodAfterAll) {
      assert.match(answer.answer, /^(help|topic [a-z-]+|group [a-z]+)$/, command);
      continue;
    }
    assert.equal(answer.ok, false, command);
    assert.ok(["not_applied", "none"].includes(answer.error.writeOutcome), command);
  }
});
