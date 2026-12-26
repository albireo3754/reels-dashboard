import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import {
  parseToolArgs,
  readToolInput,
  reservedOptions,
  resolveTool,
  toolArgOptions,
  toolFlags,
  toolNames,
  toolSlug,
} from "../../src/agent/cli/tool-command";
import { run } from "../../src/agent/cli/run";
import { autopilot } from "../../src/agent/cli/offline/autopilot";
import { briefingDraft } from "../../src/agent/cli/offline/briefing-draft";
import { prepareMedia } from "../../src/agent/cli/offline/prepare-media";
import { store } from "../../src/agent/cli/offline/store";
import { warehouse } from "../../src/agent/cli/offline/warehouse";
import { toolDefinitions, type ToolName, type ToolRecord } from "../../src/agent/tools";
import { startAgentSocket } from "../../src/middleware/agent/agent-socket";

// What the CLI takes besides the flags of the schema, each because an agent wrote it: a boolean turned off, an id
// under another name or without a flag. And what it says to a near miss.

type Answer = { code: number; document: any; sent: { name: string; args: any }[] };
/** Runs commands against a private app that records what reaches it, in a profile of its own. */
async function withApp(body: (call: (...argv: string[]) => Promise<Answer>) => Promise<void>) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-input-")));
  let sent: Answer["sent"] = [];
  const close = await startAgentSocket(root, async (name, args: any) => {
    sent.push({ name, args });
    return null;
  });
  try {
    await body(async (...argv) => {
      sent = [];
      let stdout = "";
      const code = await run(argv, {
        stdin: () => Object.assign(Readable.from([]), { isTTY: true }),
        stdout: (text) => (stdout += text),
        stderr: () => {},
        env: { REELS_USER_DATA: root, HOME: root, PATH: "" },
        cwd: () => root,
      });
      return { code, document: JSON.parse(stdout), sent };
    });
  } finally {
    await close();
    await rm(root, { recursive: true, force: true });
  }
}
const record = (name: ToolName): ToolRecord => toolDefinitions[name];
const card = "content:sample";
const uuid = "5f0c7f8e-0f0b-4c3a-9d53-0d8f1f6f0a11";

test("a boolean flag turns off with --no-", async () => {
  await withApp(async (call) => {
    const paused = await call("set-schedule", "--id", "sample", "--no-enabled");
    assert.equal(paused.code, 0);
    assert.deepEqual(paused.sent, [{ name: "reels_set_schedule", args: { id: "sample", enabled: false } }]);
    assert.equal((await call("set-schedule", "--id", "sample", "--enabled")).sent[0].args.enabled, true);
    // Its default is on, so off is the only thing worth saying.
    assert.equal((await call("edits-clip-mute", "--clip-id", uuid, "--no-muted")).sent[0].args.muted, false);

    // The other ways to say it are refused with the one that works.
    for (const args of [["--enabled=false"], ["--enabled", "false"], ["--enabled=true"], ["--no-enabled", "true"]]) {
      const { code, document, sent } = await call("set-schedule", "--id", "sample", ...args);
      assert.equal(code, 2, args.join(" "));
      assert.match(document.error.message, /--enabled .*on.*--no-enabled .*off/, args.join(" "));
      assert.deepEqual(sent, []);
    }
    const both = await call("set-schedule", "--id", "sample", "--enabled", "--no-enabled");
    assert.equal(both.code, 2);
    assert.match(both.document.error.message, /more than once/);
    // Only flags of the tool's input: --wait is the CLI's own.
    assert.equal((await call("get-render-job", "--job-id", uuid, "--no-wait")).code, 2);
    assert.equal((await call("set-schedule", "--id", "sample", "--no-name")).code, 2);
  });
});

test("every boolean flag of every tool reads both ways", async () => {
  let count = 0;
  for (const name of toolNames)
    for (const { flag, property, type } of toolFlags(name)) {
      if (type !== "boolean") continue;
      count++;
      const out = record(name).image ? ["--out", "x.png"] : [];
      for (const [word, value] of [[flag, true], [flag.replace("--", "--no-"), false]] as const)
        assert.deepEqual(await readToolInput(parseToolArgs(name, [word, ...out]), {} as never), { [property]: value }, `${name} ${word}`);
    }
  assert.ok(count > 20);
});

/** The names a card's id was given under, and the tools with one id that cannot be left out. */
const other = {
  card: toolNames.filter((name) => (record(name).cli?.ids as Record<string, string> | undefined)?.projectId === "content-card"),
  oneId: ["get-content", "get-project", "get-render-job", "form-save", "start-render", "publish-instagram", "cleanup-icloud-download-copy", "edits-clip-trim"],
  severalIds: ["merge-projects", "photos-group", "import-photos-bundle", "decide-pitch", "form-media", "photos-catalog-select"],
};

test("a switch without an off form says to leave it out", async () => {
  await withApp(async (call) => {
    const switches = (record: { name: string; actions: Record<string, { options: Record<string, { type: string }> }> }) =>
      Object.entries(record.actions).flatMap(([action, { options }]) =>
        Object.entries(options).flatMap(([name, { type }]) => (type === "boolean" ? [[[record.name, action].filter(Boolean), name] as const] : [])),
      );
    const all = [
      ...[autopilot, briefingDraft, prepareMedia, store, warehouse].flatMap(switches),
      [["get-render-job"], "wait"] as const,
      [["convert-gif"], "wait"] as const,
    ];
    assert.ok(all.length >= 15);
    for (const [words, name] of all)
      for (const wrong of [[`--${name}=true`], [`--${name}=false`], [`--no-${name}`], ...(words[0] === "get-render-job" ? [] : [[`--${name}`, "false"]])]) {
        // Of a command with a positional, a lone word is that.
        if (wrong[1] && (words[0] === "convert-gif" || ["run", "query", "search"].includes(words[1]))) continue;
        const { code, document, sent } = await call(...words, ...wrong);
        assert.equal(code, 2, `${words.join(" ")} ${wrong.join(" ")}`);
        assert.equal(document.error.message, `--${name} takes no value and has no --no- form. Write --${name} to turn it on, or leave it out.`, `${words.join(" ")} ${wrong.join(" ")}`);
        assert.deepEqual(sent, []);
      }
  });
});

test("--content-id and --id are the id flag under another name", async () => {
  const input = async (name: ToolName, ...args: string[]) =>
    readToolInput(parseToolArgs(name, [...args, ...(record(name).image ? ["--out", "x.png"] : [])]), {} as never);
  assert.ok(other.card.length > 15);
  for (const name of other.card)
    assert.deepEqual(await input(name, "--content-id", card), await input(name, "--project-id", card), name);
  for (const slug of other.oneId) {
    const name = resolveTool(slug)!;
    const [{ flag }] = toolFlags(name).filter(({ property, required }) => required && property.endsWith("Id"));
    assert.deepEqual(await input(name, "--id", "a"), await input(name, flag, "a"), slug);
  }
  for (const slug of other.severalIds) await assert.rejects(input(resolveTool(slug)!, "--id", "a"), /Unknown option '--id'/, slug);
  // An editing project is no card.
  await assert.rejects(input("reels_get_project", "--content-id", card), /Unknown option '--content-id'/);

  await withApp(async (call) => {
    const expected = [{ name: "reels_get_content", args: { projectId: card } }];
    for (const args of [["--project-id", card], ["--content-id", card], ["--id", card], [`--id=${card}`], [card]])
      assert.deepEqual((await call("get-content", ...args)).sent, expected, args.join(" "));
    assert.deepEqual((await call("call", "reels_get_content", card)).sent, expected);
    for (const args of [["--project-id", card, "--content-id", card], ["--id", "a", "--content-id", "b"], [card, "--project-id", card]]) {
      const { code, document, sent } = await call("get-content", ...args);
      assert.equal(code, 2, args.join(" "));
      assert.match(document.error.message, /^--project-id was given more than once/, args.join(" "));
      assert.deepEqual(sent, []);
    }
    const mixed = await call("get-content", "--input", "{}", "--content-id", card);
    assert.match(mixed.document.error.message, /remove --content-id\./);
    assert.match((await call("get-content", card, "--input", "{}")).document.error.message, /remove 'content:sample'\./);
  });
});

test("a read of one thing takes its id without a flag, and a write never does", async () => {
  const taking = toolNames.filter((name) => record(name).cli?.positional);
  assert.deepEqual(taking.map(toolSlug).sort(), [
    "form-get", "form-results", "get-analysis-selection", "get-content", "get-icloud-delivery", "get-icloud-download-job",
    "get-project", "get-publish-readiness", "get-render-job", "get-slowmo-job", "get-source-board", "search-analysis",
  ]);
  await withApp(async (call) => {
    for (const name of taking) {
      assert.ok(record(name).readOnly, name);
      const [{ flag, property }] = toolFlags(name).filter(({ required }) => required);
      assert.equal(record(name).cli!.positional, property, name);
      const alone = await call(toolSlug(name), uuid);
      assert.equal(alone.code, 0, name);
      assert.deepEqual(alone.sent, (await call(toolSlug(name), flag, uuid)).sent, name);
    }
    const two = await call("get-content", "a", "b");
    assert.equal(two.code, 2);
    assert.match(two.document.error.message, /^Unexpected argument 'b'\. .*one id/);

    for (const name of toolNames) {
      if (record(name).readOnly) continue;
      const { code, document, sent } = await call(toolSlug(name), "sample");
      assert.equal(code, 2, name);
      assert.equal(document.error.code, "USAGE", name);
      assert.equal(document.error.writeOutcome, "not_applied", name);
      assert.match(document.error.message, /^Unexpected argument 'sample'/, name);
      assert.deepEqual(sent, [], name);
    }
    // It says how to write the id, unless the id is there and the word is the rest of a value.
    assert.match((await call("set-publication", card)).document.error.message, /--project-id content:sample/);
    const split = (await call("edits-open-project", "--name", "My", "project")).document.error;
    assert.match(split.message, /Quote a value that has spaces/);
    const rest = (await call("set-publication", "--content-id", card, "--url", "a", "b")).document.error;
    assert.match(rest.message, /Quote a value that has spaces/);
    assert.doesNotMatch(rest.message, /--project-id b/);
  });
});

test("--input with a file's path names --input-file", async () => {
  await withApp(async (call) => {
    for (const [value, file] of [["/abs/input.json", "/abs/input.json"], ["@input.json", "input.json"], ["./my input.json", "'./my input.json'"]]) {
      const { code, document, sent } = await call("get-content", "--input", value);
      assert.equal(code, 2);
      assert.equal(document.error.code, "INVALID_JSON");
      assert.ok(document.error.hint.includes(`--input-file ${file}`), document.error.hint);
      assert.deepEqual(sent, []);
    }
    assert.ok(!("hint" in (await call("get-content", "--input", '{"projectId":"a/b"')).document.error));
  });
});

test("a mistyped flag is answered with the near ones", async () => {
  await withApp(async (call) => {
    const near = async (...argv: string[]) => {
      const { code, document, sent } = await call(...argv);
      assert.equal(code, 2, argv.join(" "));
      assert.match(document.error.message, /^Unknown option '--/, argv.join(" "));
      assert.deepEqual(sent, []);
      return document.error.didYouMean;
    };
    assert.deepEqual(await near("get-schedule-runs", "--limt", "3"), ["--limit"]);
    assert.deepEqual(await near("get-content", "--project_id", "a"), ["--project-id"]);
    assert.deepEqual(await near("start-slowmo", "--path-output", "/a"), ["--output-path"]);
    assert.deepEqual(await near("get-content", "--input-fil", "a"), ["--input-file", "--input"]);
    assert.deepEqual(await near("set-schedule", "--no-enabld"), ["--no-enabled"]);
    // The opposite of what was meant is never offered.
    assert.deepEqual(await near("edits-export", "--dry"), ["--dry-run"]);
    assert.deepEqual(await near("briefing-draft", "put", "--link"), []);
    assert.deepEqual(await near("warehouse", "search", "x", "--chanel", "blog"), ["--channel"]);
    assert.deepEqual(await near("report", "--output", "x"), ["--out"]);
    assert.deepEqual(await near("status", "--timeot", "3"), ["--timeout"]);
    assert.deepEqual(await near("tools", "--grup", "render"), ["--group"]);
    assert.deepEqual(await near("get-content", "--zzzzzz"), []);
  });
});

test("a command's words in another order, or with its group's name, are recognized", async () => {
  await withApp(async (call) => {
    for (const [guess, name] of [
      ["list-forms", "forms-list"],
      ["get-form", "form-get"],
      ["edits-publish", "publish-instagram"],
      ["projects-list", "list-projects"],
      ["render-start", "start-render"],
      ["content-get", "get-content"],
    ]) {
      const { code, document } = await call(guess);
      assert.equal(code, 2, guess);
      assert.equal(document.error.didYouMean[0], name, guess);
      assert.ok(document.error.didYouMean.length <= 3);
      assert.equal((await call("tools", guess)).document.error.didYouMean[0], name, guess);
    }
  });
});

test("a tool has one help page, with every flag, its type and which id it takes", async () => {
  const page = async (...argv: string[]) => {
    let text = "";
    const io = { stdin: () => Readable.from([]), stdout: (chunk: string) => (text += chunk), stderr: () => {}, env: {}, cwd: () => "/" };
    assert.equal(await run(argv, io), 0, argv.join(" "));
    return text;
  };
  for (const name of toolNames) {
    const slug = toolSlug(name);
    const { help } = JSON.parse(await page(slug, "--help")).data;
    assert.equal(await page("help", "--plain", slug), `${help}\n`, name);
    assert.equal(await page("tools", "--plain", slug), `${help}\n`, name);
    for (const { flag, required, default: value } of toolFlags(name)) {
      const line = new RegExp(`^  ${flag}  \\((.+)\\)$`, "m").exec(help)?.[1];
      assert.ok(line, `${name} ${flag}`);
      assert.match(line, required ? /\brequired\b/ : /\boptional\b/, `${name} ${flag}`);
      if (value !== undefined) assert.ok(line.includes(`default ${JSON.stringify(value)}`), `${name} ${flag}`);
    }
  }
  const content = JSON.parse(await page("get-content", "--help")).data.help;
  assert.match(content, /content card.*dashboard\.projects\[\]\.id/);
  assert.match(content, /--content-id, --id/);
  assert.match(content, /^Usage: reels get-content --project-id <string>$/m, "usage has the one name");
  assert.match(JSON.parse(await page("get-project", "--help")).data.help, /editing project.*editorProjects\[\]\.id/);
  assert.match(JSON.parse(await page("import-video", "--help")).data.help, /projectId.*editing project/);
  assert.match(JSON.parse(await page("set-schedule", "--help")).data.help, /^Usage: .*\[--enabled\|--no-enabled\]/m);
  // The older form of --weekly-targets still works; only its help line says so.
  const planning = JSON.parse(await page("sync-planning", "--help")).data.help;
  assert.doesNotMatch(/^Usage: .*$/m.exec(planning)![0], /--weekly-target /);
  assert.match(planning, /^  --weekly-target  .*\n(?: {6}.*\n)* {6}.*use --weekly-targets\.$/m);
});

test("no two flags of a tool answer to the same name", () => {
  for (const name of toolNames) {
    const names = [
      ...toolFlags(name).flatMap(({ flag, aliases = [], off }) => [flag, ...aliases, ...(off ? [off] : [])]),
      ...Object.keys(reservedOptions).map((word) => `--${word}`),
    ];
    assert.equal(new Set(names).size, names.length, name);
    assert.deepEqual(Object.keys(toolArgOptions(name)).map((word) => `--${word}`).sort(), names.sort(), name);
  }
});
