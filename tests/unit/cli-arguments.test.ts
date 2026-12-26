import test from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { runCommand, type CommandRecord } from "../../src/agent/cli/command";
import { autopilot } from "../../src/agent/cli/offline/autopilot";
import { briefingDraft } from "../../src/agent/cli/offline/briefing-draft";
import { collectInstagram } from "../../src/agent/cli/offline/collect-instagram";
import { prepareMedia } from "../../src/agent/cli/offline/prepare-media";
import { report } from "../../src/agent/cli/offline/report";
import { store } from "../../src/agent/cli/offline/store";
import { warehouse } from "../../src/agent/cli/offline/warehouse";
import { workCopy } from "../../src/agent/cli/offline/work-copy";

// What each command that works without the app makes of its arguments: the same values as the parser each one had of
// its own before the records. Nothing runs here. blog-outreach leaves its arguments to the Bun program
// (blog-outreach-cli.test.ts).

const records = Object.fromEntries(
  ([autopilot, briefingDraft, collectInstagram, prepareMedia, report, store, warehouse, workCopy] as CommandRecord<unknown>[]).map(
    (record) => [record.name, record],
  ),
);
/** The action a command line reaches, with its options, other arguments and whether it only reads. */
async function read([name, ...args]: string[]) {
  const record = records[name];
  assert.ok(record, name);
  const actions = Object.fromEntries(
    Object.entries(record.actions).map(([action, entry]) => [
      action,
      { ...entry, run: (_: unknown, values: object, rest: string[]) => ({ data: { action, values: { ...values }, rest } }) },
    ]),
  );
  const scope: { readOnly?: boolean } = {};
  const { data } = await runCommand({ ...record, actions }, args, scope, () => undefined);
  return { ...(data as { action: string; values: Record<string, unknown>; rest: string[] }), reads: scope.readOnly };
}
type Call = [args: string[], action: string, values: Record<string, unknown>, rest?: string[], reads?: true];
async function expect(calls: Call[]) {
  for (const [args, action, values, rest = [], reads = false] of calls)
    assert.deepEqual(await read(args), { action, values, rest, reads }, args.join(" "));
}

test("the lines that run unattended mean what they did", async () => {
  await expect([
    // LaunchAgents, the executor a tick starts, and the lines the app and the mobile site print
    [["autopilot", "tick"], "tick", {}],
    [["autopilot", "tick", "--refresh-only"], "tick", { "refresh-only": true }],
    [["autopilot", "execute", "--run", "20261116-a_b"], "execute", { run: "20261116-a_b" }],
    [["autopilot", "inbox"], "inbox", {}, [], true],
    [["autopilot", "resolve", "linear:i1"], "resolve", {}, ["linear:i1"]],
    [["autopilot", "connect-linear"], "connect-linear", {}],
    // Daily collection and analysis scripts
    [["collect-instagram-insights", "--source", "scheduled"], "", { source: "scheduled" }],
    [["warehouse", "sync"], "sync", {}],
    [["warehouse", "query", "SELECT count(*) items FROM dim_content_items"], "query", {}, ["SELECT count(*) items FROM dim_content_items"], true],
    [
      ["warehouse", "search", "초밥", "--channel", "blog", "--ownership", "reference", "--include", "metadata", "--limit", "3"],
      "search",
      { channel: "blog", ownership: "reference", include: "metadata", limit: "3" },
      ["초밥"],
      true,
    ],
  ]);
});

test("the LaunchAgent templates call actions that exist", async () => {
  const files = globSync("automation/launchd/*.template");
  assert.ok(files.length >= 2);
  for (const file of files) {
    const list = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(readFileSync(file, "utf8"))![1];
    const words = [...list.matchAll(/<string>([\s\S]*?)<\/string>/g)].flatMap(([, word]) => word.split(/\s+/));
    const [name, action, ...rest] = words.slice(words.indexOf("autopilot"));
    assert.equal((await read([name, action, ...rest.filter((word) => word.startsWith("--"))])).action, "tick", file);
  }
});

test("every other option arrives as it was given", async () => {
  await expect([
    [["report", "--out", "./x.html", "--now=2026-11-17T09:00:00+09:00"], "", { out: "./x.html", now: "2026-11-17T09:00:00+09:00" }, [], true],
    [["prepare-media", "--list"], "", { list: true }, [], true],
    [["prepare-media", "--project-id", "a", "--selection", "-", "--destination", "/abs/new"], "", { "project-id": "a", selection: "-", destination: "/abs/new" }],
    [["work-copy", "--file", "/abs/a.jpg", "--file", "/abs/b.mov", "--destination", "/abs/new"], "", { file: ["/abs/a.jpg", "/abs/b.mov"], destination: "/abs/new" }],
    [
      ["briefing-draft", "put", "--project-id", "content:a", "--video", "a.mp4", "--no-link", "--transcode", "never", "--verify-download"],
      "put",
      { "project-id": "content:a", video: "a.mp4", "no-link": true, transcode: "never", "verify-download": true },
    ],
    [["briefing-draft", "put", "--project-id", "content:a", "--video", "a.mp4", "--dry-run"], "put", { "project-id": "content:a", video: "a.mp4", "dry-run": true }, [], true],
    [["briefing-draft", "status", "--project-id", "content:a"], "status", { "project-id": "content:a" }, [], true],
    [
      ["store", "migrate", "--apply", "--link", "r1=a", "--link", "r2=b", "--accept-missing-run", "r3", "--workflow-data", "/abs/w"],
      "migrate",
      { apply: true, link: ["r1=a", "r2=b"], "accept-missing-run": ["r3"], "workflow-data": "/abs/w" },
    ],
    [["store", "migrate", "--verify"], "migrate", { verify: true }, [], true],
    // Neither read nor write can be told from it, so it is not called a read.
    [["store", "migrate", "--dry-run", "--apply"], "migrate", { "dry-run": true, apply: true }],
    [["store", "link-run", "run", "content:a"], "link-run", {}, ["run", "content:a"]],
    [["autopilot", "tick", "--dry-run", "--now", "2026-11-16T05:00:00Z"], "tick", { "dry-run": true, now: "2026-11-16T05:00:00Z" }, [], true],
    [["autopilot", "run", "--manual", "a", "b"], "run", { manual: true }, ["a", "b"]],
    [["autopilot", "run", "a", "--manual"], "run", { manual: true }, ["a"]],
    [["autopilot", "pause", "--reason=--away"], "pause", { reason: "--away" }],
    [["warehouse", "sync", "--agent-runs-dir", "a", "--agent-runs-dir", "b", "--db", "w"], "sync", { "agent-runs-dir": ["a", "b"], db: "w" }],
    [["warehouse", "query", "--plain", "--limit", "5", "--", "SELECT 1"], "query", { plain: true, limit: "5" }, ["SELECT 1"], true],
    [["warehouse", "ingest-ref", "--stdin"], "ingest-ref", { stdin: true }],
    [["warehouse", "log-decision", "--issue", "a", "--reverts", "--supersedes", "cli:b"], "log-decision", { issue: "a", reverts: true, supersedes: "cli:b" }],
    [["warehouse", "log-failure", "--message", "m"], "log-failure", { message: "m" }],
    [["warehouse", "lookup-failure", "--message", "m", "--exit-code", "3"], "lookup-failure", { message: "m", "exit-code": "3" }, [], true],
  ]);
});

/** The `reels` calls in one example line, as the shell would split them. */
const callsIn = (example: string) =>
  example
    .split(/ (?:&&|\|) /)
    .map((part) => [...part.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map(([, single, double, bare]) => single ?? double ?? bare))
    .flatMap(([program, ...args]) => (program === "reels" ? [args] : []));

test("every example and usage a help page prints is one its command accepts", async () => {
  for (const record of Object.values(records)) {
    const examples = [...(record.examples ?? []), ...Object.values(record.actions).flatMap((action) => action.examples)];
    for (const example of examples) {
      const calls = callsIn(example);
      assert.ok(calls.length, example);
      for (const call of calls) assert.equal(typeof (await read(call)).action, "string", example);
    }
    for (const [name, action] of Object.entries(record.actions)) {
      assert.equal(action.examples.length > 0, !action.hidden, `${record.name} ${name}`);
      // Usage written by hand names only options there are.
      for (const [, flag] of (action.usage ?? "").matchAll(/--([a-z][a-z-]*)/g))
        assert.ok(Object.hasOwn(action.options, flag), `${record.name} ${name}: --${flag}`);
    }
  }
});
