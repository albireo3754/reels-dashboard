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
    env: { REELS_USER_DATA: nowhere, HOME: nowhere, PATH: "", REELS_WORKFLOW_URL: "http://127.0.0.1:2" },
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
    assert.equal(plain.stdout, `${help}\n`, name);
    // Words such as `tick` or `migrate`; a value like `posts` in that place still asks for help.
    for (const word of ["tools", "help", "call", "completion"].includes(name) ? [] : (builtinFor(name)?.completions?.() ?? []))
      if (!word.startsWith("-")) assert.equal(typeof (await json(name, word, "--help")).document.data?.help, "string", `${name} ${word}`);
  }
});

test("a command with actions explains itself, each action, and what was wrong with a call", async () => {
  assert.deepEqual(await json(), await json("--help"));
  const actions: Record<string, [action: string, near: string, option: string]> = {
    autopilot: ["tick", "tikc", "--refresh-only"],
    "blog-outreach": ["neighbor-sync", "neighbour-sync", "--only"],
    "briefing-draft": ["put", "putt", "--verify-download"],
    store: ["migrate", "migrat", "--accept-missing-run"],
    warehouse: ["search", "serach", "--entity-type"],
    workflow: ["submit", "submitt", "--input-file"],
  };
  for (const [name, [action, near, option]] of Object.entries(actions)) {
    const page = (await json(name, "--help")).document.data.help;
    const bare = await json(name);
    assert.equal(bare.code, 0, `reels ${name}`);
    assert.equal(bare.document.data.help, page);
    for (const args of [[name, action, "--help"], [name, action, "-h"], ["help", name, action]]) {
      const { code, document } = await json(...args);
      assert.equal(code, 0, args.join(" "));
      assert.ok(document.data.help.startsWith(`Usage: reels ${name} ${action} `), args.join(" "));
      assert.match(document.data.help, new RegExp(`^ {2}${option}( |$)`, "m"));
    }
    const { code, document } = await json(name, near, "foo");
    assert.equal(code, 2, near);
    assert.deepEqual(document.error.didYouMean, [action]);
    assert.ok(document.error.message.startsWith(`Unknown ${name} command: ${near}. Commands: `), document.error.message);
  }
  // The internal executor is in neither the list nor the suggestions.
  assert.doesNotMatch((await json("autopilot")).document.data.help, /execute/);
  assert.deepEqual((await json("autopilot", "exeute")).document.error.didYouMean, []);
  // The message names the wrong option, and usage is that of the action.
  const wrong = await json("warehouse", "search", "x", "--chanel", "blog");
  assert.match(wrong.document.error.message, /--chanel/);
  assert.match(wrong.document.error.usage, /^reels warehouse search <text> /);
});

test("reels tools says which commands need the app and what their actions change", async () => {
  const { builtins } = (await json("tools")).document.data;
  const entry = (name: string) => builtins.find(({ command }: { command: string }) => command === `reels ${name}`);
  for (const { command, needsApp, readOnly, actions } of builtins) {
    const expected: Record<string, unknown> = { "reels briefing-draft": "partial", "reels workflow": true };
    assert.equal(needsApp, expected[command] ?? false, command);
    assert.equal(typeof readOnly === "boolean", actions === undefined, `${command}: its own effects or its actions'`);
  }
  assert.deepEqual(entry("store").actions, [
    { name: "migrate", readOnly: false },
    { name: "status", readOnly: true },
    { name: "link-run", readOnly: false },
  ]);
  assert.deepEqual(entry("briefing-draft").actions[0], { name: "put", readOnly: false, destructive: true, openWorld: true });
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

test("the help of a workflow action lists the fields of its JSON input", async () => {
  const { help } = (await json("workflow", "submit", "--help")).document.data;
  assert.match(help, /^ {2}outcome {2}\(done\|pass\|revise\|blocked\|cancel, required\)$/m);
  assert.match(help, /^ {2}evidence {2}\(list of string, optional\)$/m);
  // A chat with an older installed CLI reads the repository's skill first, so the way without this command stays there.
  const skill = await readFile("skills/reels-workflow/SKILL.md", "utf8");
  assert.match(skill, /npm run --silent workflow -- /);
  assert.ok(JSON.parse(await readFile("package.json", "utf8")).scripts.workflow);
});
