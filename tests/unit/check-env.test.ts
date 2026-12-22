import test from "node:test";
import assert from "node:assert/strict";

test("a new environment variable name fails the check; pass-through and known names do not", async () => {
  const { envNames, newEnvNames } = await import(new URL("../../scripts/check-env.mjs", import.meta.url).href);
  assert.deepEqual([...envNames('a(process.env.REELS_NEW, process.env["OTHER"], import.meta.env.SITE, { ...process.env }, process.env[key])')],
    ["REELS_NEW", "OTHER", "SITE"]);
  const sources: [string, string][] = [["src/a.ts", "process.env.PATH; process.env.REELS_NEW_SWITCH"]];
  assert.deepEqual([...newEnvNames(sources, ["PATH"])], [["REELS_NEW_SWITCH", "src/a.ts"]]);
  assert.equal(newEnvNames(sources, ["PATH", "REELS_NEW_SWITCH"]).size, 0);
});
