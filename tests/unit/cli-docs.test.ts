import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { builtins } from "../../src/agent/cli/builtins";
import { documents, withParts } from "../../src/agent/cli/docs";
import { errorCodes } from "../../src/agent/tools";

test("the lists and tables in the documents are the ones the records give", async () => {
  for (const file of Object.keys(documents)) {
    const text = await readFile(file, "utf8");
    // By line, so a failure shows the row that is behind instead of the whole document.
    assert.deepEqual(text.split("\n"), withParts(file, text).split("\n"), `${file}: npm run cli:docs writes it`);
  }
});

test("a document that lost a list, or names one that does not exist, is refused", () => {
  const [file] = Object.keys(documents);
  assert.throws(() => withParts(file, "no lists"), /put <!-- cli:/);
  assert.throws(() => withParts(file, "<!-- cli:nope --><!-- /cli -->"), /no part is called nope/);
});

test("the command table has every command, and the error table every code", async () => {
  const text = await readFile("docs/cli-usage.md", "utf8");
  for (const { name } of builtins)
    if (!name.startsWith("-")) assert.match(text, new RegExp(`^\\| \`reels ${name}[ \`].* \\| (yes|no|partly) \\| \\S`, "m"), name);
  for (const code of Object.keys(errorCodes)) assert.ok(text.includes(`\`${code}\``), code);
});

test("the first screen names every command that does work, and every tool group", async () => {
  const { toolGroupIds } = await import("../../src/agent/cli/tool-groups");
  const help = builtins.find(({ name }) => name === "--help")!.help!;
  for (const { name, needsApp, aboutCli } of builtins)
    if (needsApp !== undefined && !aboutCli) assert.match(help, new RegExp(`(reels|\\|) ${name}(?![a-z-])`), name);
  const line = (label: string) => help.split("\n").find((text) => text.startsWith(`${label}:`)) ?? "";
  for (const id of toolGroupIds) assert.match(line("Tools"), new RegExp(`[<|]${id}[|>]`), id);
  // Where to start, then the guide, the tools and what works without the app, before the rest.
  const labels = help.split("\n").slice(1).map((text) => text.split(":")[0]);
  assert.deepEqual(labels.slice(0, 3), ["Start", "Agents", "Tools"]);
  assert.equal(labels.at(-1), "Exit codes");
});
