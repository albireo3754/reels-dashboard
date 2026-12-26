import test from "node:test";
import assert from "node:assert/strict";
import { actionOf, commandUsage, defineCommand, runCommand, type CommandRecord, type Scope } from "../../src/agent/cli/command";
import { CliError } from "../../src/agent/cli/outcome";

// The router that every command without the app goes through, on a made-up command. What each real command says is in
// tests/fixtures/cli-surface.json.

type Context = { calls: unknown[] };
const action = actionOf<Context>();
const sample: CommandRecord<Context> = {
  name: "sample",
  summary: "Keep samples.",
  needsApp: false,
  notes: "Samples are private.",
  examples: ["reels sample list"],
  context: () => ({ calls: [] }),
  actions: {
    list: action({
      summary: "Print them.",
      options: { limit: { type: "string", value: "n", summary: "At most this many." } },
      readOnly: true,
      examples: ["reels sample list --limit 3"],
      run: ({ calls }, values) => ({ data: calls.push(["list", values]) }),
    }),
    save: action({
      summary: "Store one.",
      positionals: [{ name: "key" }, { name: "part", rest: true }],
      options: {
        file: { type: "string", value: "path", required: true, summary: "What to store." },
        mode: { type: "string", choices: ["fast", "safe"], summary: "How." },
        tag: { type: "string", multiple: true, summary: "A label." },
        "dry-run": { type: "boolean", summary: "Print the plan." },
      },
      readOnly: (values) => values["dry-run"] === true,
      effects: { destructive: true },
      aliases: ["keep"],
      examples: ["reels sample save a b --file c"],
      run: ({ calls }, values, positionals) => {
        // The record types these: a required option is a string, a repeatable one a list, a choice one of its words.
        const file: string = values.file;
        const tags: string[] | undefined = values.tag;
        const mode: "fast" | "safe" | undefined = values.mode;
        if (file === "refused") throw new CliError("USAGE", "--file is refused.");
        if (file === "broken") throw new Error("disk");
        return { data: calls.push(["save", { file, tags, mode }, positionals]) };
      },
    }),
    show: action({
      summary: "Print one.",
      options: {
        "sample-id": { type: "string", value: "id", required: true, positional: true, summary: "Which one." },
        long: { type: "boolean", summary: "All of it." },
      },
      readOnly: true,
      examples: ["reels sample show --sample-id a"],
      run: ({ calls }, values) => ({ data: calls.push(["show", values["sample-id"], values.long]) }),
    }),
    internal: action({ summary: "For the program.", options: {}, readOnly: false, hidden: true, examples: [], run: () => ({ data: "ran" }) }),
  },
  failure: (error, call) => new CliError("SAMPLE_FAILED", `${(error as Error).message} in ${call.action}`),
};

async function call(...args: string[]) {
  const calls: unknown[] = [];
  const scope: Pick<Scope, "readOnly"> = {};
  try {
    const { data } = await runCommand(sample, args, scope, () => ({ calls }));
    return { calls, scope, help: (data as { help?: string }).help };
  } catch (error) {
    assert.ok(error instanceof CliError);
    assert.deepEqual(calls, [], "a refused call did nothing");
    return { calls, scope, error };
  }
}

test("arguments reach an action as its record describes them", async () => {
  assert.deepEqual((await call("list")).calls, [["list", { __proto__: null }]]);
  const saved = ["save", { file: "c", tags: ["x", "y"], mode: "safe" }, ["a", "b", "-c"]];
  assert.deepEqual((await call("save", "a", "--tag", "x", "b", "--file=c", "--mode", "safe", "--tag=y", "--", "-c")).calls, [saved]);
  assert.deepEqual((await call("keep", "a", "b", "--file", "c")).calls, [["save", { file: "c", tags: undefined, mode: undefined }, ["a", "b"]]]);
});

test("a call is refused before anything runs, with the usage of its action", async () => {
  const refusals: [string[], RegExp][] = [
    [["save", "a", "b"], /^save needs --file\.$/],
    [["save", "--file", "c"], /^save needs <key> and <part>\.\.\.\.$/],
    [["save", "a", "b", "--file", ""], /^save needs --file\.$/],
    [["save", "a", "b", "--file", "c", "--mode", "slow"], /^--mode must be fast or safe\.$/],
    [["save", "a", "b", "--file", "c", "--file", "d"], /^--file was given more than once\.$/],
    [["save", "a", "b", "--fiel", "c"], /^Unknown option '--fiel'/],
    [["save", "a", "b", "--file", "--help"], /starts with a dash/],
    [["save", "a", "b", "--file", "refused"], /^--file is refused\.$/],
  ];
  for (const [args, message] of refusals) {
    const { error, scope } = await call(...args);
    assert.equal(error?.code, "USAGE", args.join(" "));
    assert.match(error!.message, message);
    assert.equal(error!.details.usage, "reels sample save --file <path> <key> <part>... [--mode <fast|safe>] [--tag <text>]... [--dry-run]");
    assert.equal(scope.readOnly, false);
  }
  const extra = await call("list", "a", "b");
  assert.match(extra.error!.message, /^Unexpected argument 'a'/);
  assert.equal(extra.scope.readOnly, true, "a mistake in a read is one too");
  assert.equal((await call("save", "--dry-run", "--nope")).scope.readOnly, true);
});

test("the id of a read may stand alone", async () => {
  for (const args of [["a", "--long"], ["--long", "a"], ["--sample-id", "a", "--long"]])
    assert.deepEqual((await call("show", ...args)).calls, [["show", "a", true]], args.join(" "));
  const refusals: [string[], RegExp][] = [
    [[], /^show needs --sample-id\.$/],
    [["a", "b"], /^Unexpected argument 'b'\. show reads one id per call\.$/],
    [["a", "--sample-id", "a"], /^--sample-id was given more than once: 'a' and --sample-id mean the same\.$/],
  ];
  for (const [args, message] of refusals) assert.match((await call("show", ...args)).error!.message, message);
  assert.match((await call("show", "--help")).help!, /^ {2}--sample-id <id> {2}Which one\. Also the value alone: reels sample show <id>\.$/m);
});

test("an unknown action names the near ones, and a missing one is asked for", async () => {
  const { error } = await call("lits");
  assert.equal(error!.message, "Unknown sample command: lits. Commands: list, save, show.");
  assert.deepEqual(error!.details.didYouMean, ["list"]);
  assert.equal(error!.details.usage, "reels sample <list|save|show> [options]");
  assert.deepEqual((await call("internl")).error!.details.didYouMean, [], "a hidden action is not suggested");
  assert.match((await call("--limit", "3", "list")).error!.message, /needs a command first: list, save or show/);
  // It still runs.
  assert.equal((await runCommand(sample, ["internal"], {}, () => ({ calls: [] }))).data, "ran");
});

test("help needs no arguments and no context", async () => {
  const nothing = () => assert.fail("help asks for no context");
  const page = async (...args: string[]) => ((await runCommand(sample, args, {}, nothing)).data as { help: string }).help;
  const whole = await page();
  for (const args of [["--help"], ["-h"], ["nope", "--help"]]) assert.equal(await page(...args), whole);
  assert.match(whole, /^Usage: reels sample <list\|save\|show> \[options\]\n/);
  assert.match(whole, /^ {2}save --file <path> <key> <part>\.\.\. .*\n {6}Store one\. \(destructive\)$/m);
  assert.doesNotMatch(whole, /internal/);
  const save = await page("save", "a", "--help");
  assert.equal(await page("keep", "-h"), save);
  assert.match(save, /^ {2}--mode <fast\|safe> {2}How\.$/m);
  assert.match(save, /^Alias: reels sample keep$/m);
  assert.match(save, /^Example: reels sample save a b --file c$/m);
});

test("an error of a service is translated once, and a refusal of the CLI is left alone", async () => {
  const { error } = await call("save", "a", "b", "--file", "broken");
  assert.equal(error!.code, "SAMPLE_FAILED");
  assert.equal(error!.message, "disk in save");
});

test("the built-in lists its words, values and effects from the record", () => {
  const builtin = defineCommand(sample);
  assert.equal(builtin.usage, commandUsage(sample));
  assert.deepEqual(builtin.completions!(), [
    "list", "save", "keep", "show", "--limit", "--file", "--mode", "--tag", "--dry-run", "--sample-id", "--long", "--help",
  ]);
  assert.deepEqual(builtin.completionValues!(), ["--limit", "--file", "--mode", "--tag", "--sample-id"]);
  assert.deepEqual(builtin.actions, [
    { name: "list", readOnly: true },
    { name: "save", readOnly: false, destructive: true },
    { name: "show", readOnly: true },
  ]);
});
