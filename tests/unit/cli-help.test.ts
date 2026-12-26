import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { agentTopics } from "../../src/agent/cli/agent-guide";
import { builtinCommands, builtinFor } from "../../src/agent/cli/builtins";
import { run } from "../../src/agent/cli/run";
import { toolNames, toolSlug } from "../../src/agent/cli/tool-command";
import { toolGroupIds, toolGroupOf } from "../../src/agent/cli/tool-groups";

// Help is where an agent that guessed wrong ends up, so every page has the promised shape and every
// near miss leads somewhere. No profile exists here: none of these calls may need one.

const nowhere = "/nonexistent/reels";
async function text(...argv: string[]) {
  let stdout = "";
  const code = await run(argv, {
    stdin: () => Object.assign(Readable.from([]), { isTTY: true }),
    stdout: (chunk) => (stdout += chunk),
    stderr: () => {},
    env: { REELS_USER_DATA: nowhere, HOME: nowhere, PATH: "" },
    cwd: () => nowhere,
  });
  return { code, stdout };
}
async function json(...argv: string[]) {
  const { code, stdout } = await text(...argv);
  assert.match(stdout, /^\{.*\}\n$/, `${argv.join(" ")}: one line of JSON`);
  return { code, document: JSON.parse(stdout) };
}

test("every command prints its help as JSON, and as text only under help --plain", async () => {
  for (const name of [...builtinCommands, ...toolNames.map(toolSlug)]) {
    const { code, document } = await json(name, "--help");
    assert.equal(code, 0, name);
    const help = document.data?.help;
    assert.equal(typeof help, "string", name);
    assert.deepEqual((await json("help", name)).document, document, name);
    const plain = await text("help", "--plain", name);
    assert.equal(plain.code, 0, `help --plain ${name}`);
    // A tool's plain page is the fuller one of `reels tools --plain <tool>`.
    if (builtinCommands.includes(name)) assert.equal(plain.stdout, `${help}\n`, name);
    // Words such as `tick` or `migrate`; a value like `posts` in that place still asks for help.
    for (const word of ["tools", "help", "call", "completion"].includes(name) ? [] : (builtinFor(name)?.completions?.() ?? []))
      if (!word.startsWith("-")) assert.equal(typeof (await json(name, word, "--help")).document.data?.help, "string", `${name} ${word}`);
  }
});

test("a tool group's name opens the agent guide that covers its tools", async () => {
  const topics = agentTopics();
  for (const group of toolGroupIds) {
    const { code, document } = await json("help", "agent", group);
    assert.equal(code, 0, group);
    const topic = topics.find(({ id }) => id === document.data.topic);
    assert.ok(topic, group);
    // The right guide names at least one tool of the group.
    const slugs = toolNames.filter((name) => toolGroupOf[name] === group).map(toolSlug);
    assert.ok(slugs.some((slug) => topic.guide.includes(slug)), `${group}: ${topic.id}`);
  }
  for (const [group, topic] of [["editor", "editing"], ["render", "editing"], ["planning", "content"], ["transcription", "transcription"]])
    assert.equal((await json("help", "agent", group)).document.data.topic, topic);
  assert.equal((await text("help", "--plain", "agent", "render")).stdout, topics.find(({ id }) => id === "editing")!.guide);
  // A mistyped group is offered too: `editro` is not the Edits app.
  assert.ok((await json("help", "agent", "rendr")).document.error.didYouMean.includes("render"));
});

test("a tool group's name used as a command leads to the group's tools", async () => {
  for (const group of toolGroupIds) {
    const list = await json("tools", "--group", group);
    assert.deepEqual(await json("help", group), list, group);
    assert.equal((await text("help", "--plain", group)).stdout, (await text("tools", "--plain", "--group", group)).stdout, group);
    for (const argv of [[group], [group, "--help"], ["tools", group], ["call", group]]) {
      const { code, document } = await json(...argv);
      assert.equal(code, 2, argv.join(" "));
      assert.deepEqual(document.error.next, [`reels tools --group ${group}`], argv.join(" "));
    }
  }
});

test("reels workflow says where workflows are run", async () => {
  for (const argv of [["workflow"], ["workflow", "get", "sample"], ["workflow", "--help"], ["help", "workflow"]]) {
    const { code, document } = await json(...argv);
    assert.equal(code, 2, argv.join(" "));
    assert.equal(document.error.code, "USAGE");
    assert.deepEqual(document.error.next, ["reels help agent workflow"], argv.join(" "));
    assert.match(document.error.hint, /npm run --silent workflow -- /);
  }
  assert.equal((await json("help", "agent", "workflow")).code, 0);
  const scripts = JSON.parse(await readFile("package.json", "utf8")).scripts;
  assert.ok(scripts.workflow, "the script the hint names");
});
