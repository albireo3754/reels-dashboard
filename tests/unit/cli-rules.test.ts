import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { annotationsOf, toolDefinitions, type ToolName, type ToolRecord } from "../../src/agent/tools";
import { runToolsCommand } from "../../src/agent/cli/call-tools";
import { guidance, inFlight } from "../../src/agent/cli/call-guidance";
import { smallerCall } from "../../src/agent/cli/large-output";
import { builtinCommands, builtins, builtinSummaries } from "../../src/agent/cli/builtins";
import type { OptionRecord } from "../../src/agent/cli/command";
import { autopilot } from "../../src/agent/cli/offline/autopilot";
import { blogOutreach } from "../../src/agent/cli/offline/blog-outreach";
import { briefingDraft } from "../../src/agent/cli/offline/briefing-draft";
import { collectInstagram } from "../../src/agent/cli/offline/collect-instagram";
import { prepareMedia } from "../../src/agent/cli/offline/prepare-media";
import { report } from "../../src/agent/cli/offline/report";
import { store } from "../../src/agent/cli/offline/store";
import { warehouse } from "../../src/agent/cli/offline/warehouse";
import { workCopy } from "../../src/agent/cli/offline/work-copy";
import { workflow } from "../../src/agent/cli/workflow-command";
import {
  parseToolArgs,
  resolveTool,
  toolExample,
  toolFlags,
  toolNames,
  propertyFlag,
  toolSchema,
  toolSlug,
} from "../../src/agent/cli/tool-command";
import { nextCommands } from "./cli-next";

// Rules every tool record has to meet, so a new tool cannot leave an agent with a wrong next step. What the CLI
// answers for each tool is in cli-surface.json; these say why a record without a declaration is not finished.
// docs/cli-rules.md has the rules with their reasons. The exceptions listed here are names that callers already use:
// a list may lose a line and never gets a new one, and a line that is no longer needed fails too.

const record = (name: ToolName): ToolRecord => toolDefinitions[name];
const writes = toolNames.filter((name) => !record(name).readOnly);

/** The commands that are no tools and have a record, action by action. */
const commandRecords = [workflow, prepareMedia, workCopy, collectInstagram, autopilot, blogOutreach, briefingDraft, report, store, warehouse];
type ActionOfCommand = {
  command: string;
  word: string;
  options: Record<string, OptionRecord>;
  readOnly: boolean | ((values: Record<string, unknown>) => boolean);
};
const commandActions = commandRecords.flatMap(({ name, actions }) =>
  Object.entries(actions).map(([word, { options, readOnly }]): ActionOfCommand => ({
    command: word ? `${name} ${word}` : name,
    word,
    options,
    readOnly: readOnly as ActionOfCommand["readOnly"],
  })),
);

type Schema = { properties?: Record<string, Schema>; type?: unknown };
/** Each field holds its own name, one level into objects, as `reuse.projectId` needs. */
function named({ properties }: Schema, path: string[] = []): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties ?? {}).map(([key, value]) => [
      key,
      value.properties ? named(value, [...path, key]) : [...path, key].join("."),
    ]),
  );
}
const inputOf = (name: ToolName) => named(toolSchema(name) as Schema);
/** The input field that carries what an earlier read returned; the app refuses the call when it is old. */
const revisionField = (name: ToolName) =>
  toolFlags(name).find(({ property }) => /^expected|^indexRunId$/.test(property))?.property;

/** Reads that a suggested command may name although the tool can also write, with the flags that make it a read. */
const readingModes = ["publish-instagram --mode status"];
/** They only print, but opening their database creates or upgrades it, so the record does not call them reads. */
const readingActions = ["blog-outreach candidates"];
/** The command is one the CLI accepts with these flags, and it only reads. */
function assertRead(command: string, from: string) {
  const [program, name, ...args] = command.split(" ");
  assert.equal(program, "reels", from);
  if (name === "status") return assert.deepEqual(args, [], from);
  if (name === "help" || name === "tools") return;
  const tool = resolveTool(name);
  if (!tool) {
    const action = commandActions.find((known) => known.command === name || known.command === `${name} ${args[0]}`);
    assert.ok(action, `${from}: ${command}`);
    const flags = args.filter((arg) => arg.startsWith("--")).map((arg) => arg.slice(2));
    for (const flag of flags) assert.ok(Object.hasOwn(action.options, flag), `${from}: ${command} has no --${flag}`);
    const reads =
      typeof action.readOnly === "function" ? action.readOnly(Object.fromEntries(flags.map((flag) => [flag, true]))) : action.readOnly;
    return assert.ok(reads || readingActions.includes(action.command), `${from}: ${command} writes`);
  }
  assert.ok(record(tool).readOnly || readingModes.some((mode) => command.startsWith(`reels ${mode}`)), `${from}: ${command} writes`);
  parseToolArgs(tool, args);
  for (const { flag, required } of toolFlags(tool)) if (required) assert.ok(args.includes(flag), `${from}: ${command} lacks ${flag}`);
}

test("a write with an unknown outcome names what to read, or says what to check", () => {
  for (const name of writes) {
    const { state, list, hint } = record(name).failure ?? {};
    assert.ok(state || list || hint, `${name}: declare failure.state, .list or .hint`);
    const { next = [], hint: said } = inFlight(name, inputOf(name));
    assert.ok(next.length || hint, name);
    for (const command of next) assertRead(command, name);
    if (hint) assert.ok(said?.includes(hint), `${name}: the hint is shown`);
    assert.match(said!, /may still apply/, name);
  }
});

test("every next command that the code writes itself is a read", async () => {
  const { found, unread } = await nextCommands();
  assert.deepEqual(unread, [], "Write the command so that tests/unit/cli-next.ts can follow it.");
  assert.ok(found.length >= 20);
  for (const { command, from } of found) assertRead(command, from);
});

test("a tool that takes a revision names the read that returns it, the field and the input to put it in", () => {
  for (const name of toolNames) {
    const field = revisionField(name);
    if (!field) continue;
    const { revision } = record(name).failure ?? {};
    assert.ok(revision, `${name}: declare failure.revision`);
    const { next, hint } = guidance("STALE_INPUT", inputOf(name), name);
    assert.equal(next?.length, 1, name);
    assertRead(next![0], name);
    assert.equal(hint, `Use .data.${revision.field} as ${field}.`, name);
  }
});

test("a declared read exists, and so does the input field its id comes from", () => {
  for (const name of toolNames) {
    const { state, list, revision } = record(name).failure ?? {};
    if (list) assertRead(`reels ${list}`, name);
    for (const read of [state, revision]) {
      if (!read?.by) continue;
      const [first, ...inner] = (typeof read.by === "string" ? read.by : read.by.from).split(".");
      let schema: Schema | undefined = (toolSchema(name) as Schema).properties?.[first];
      for (const key of inner) schema = schema?.properties?.[key];
      assert.ok(schema, `${name}: ${JSON.stringify(read.by)}`);
    }
  }
});

test("a tool that answers with a job can wait for it, and the job can be found again", () => {
  // Their end is not in the job alone, or nobody has polled them over and over: a delivery ends with its upload.
  const without = ["reels_start_icloud_delivery", "reels_get_icloud_delivery"];
  const reads = toolNames.filter((name) => record(name).readOnly && record(name).cli?.ids && "jobId" in record(name).cli!.ids!);
  assert.ok(reads.length >= 4);
  for (const name of reads.filter((read) => !without.includes(read)))
    assert.equal(record(name).cli?.wait?.poll, toolSlug(name), `${name}: declare cli.wait`);
  for (const name of toolNames) {
    const { cli, failure } = record(name);
    if (!cli?.wait) continue;
    const poll = resolveTool(cli.wait.poll);
    assert.ok(poll && reads.includes(poll), `${name}: ${cli.wait.poll} reads the job`);
    assert.equal(record(poll).cli?.wait, cli.wait, `${name}: the start and the read tell the same story`);
    const outcomes = Object.values(cli.wait.states);
    for (const outcome of ["running", "done", "failed", "cancelled"]) assert.ok(outcomes.includes(outcome as never), `${name}: ${outcome}`);
    // A lost answer leaves only the lists of the app to find the job in.
    if (!record(name).readOnly) assert.match(failure?.state?.command ?? "", /^(status|get-app-state)$/, name);
  }
});

test("a flag whose id has been mistaken for another kind says which kind it is", () => {
  // One flag name, several kinds: a project id is a card, an editing project or an Edits app project.
  const mixedUp = ["projectId", "targetId", "editsProjectId", "jobId", "formId"];
  for (const name of toolNames) {
    const ids: Partial<Record<string, string>> = record(name).cli?.ids ?? {};
    const { properties = {} } = toolSchema(name) as Schema;
    for (const property of Object.keys(properties))
      if (mixedUp.includes(property) || (property === "id" && toolSlug(name).includes("schedule")))
        assert.ok(ids[property], `${name}: declare cli.ids.${property}`);
    for (const path of Object.keys(ids))
      assert.ok(path.split(".").reduce<Schema | undefined>((at, key) => at?.properties?.[key], { properties }), `${name}: ${path}`);
  }
});

test("a write's example states every required choice itself, and none that publishes or undoes", () => {
  for (const name of writes) {
    const sample = record(name).cli?.sample as Record<string, string> | undefined;
    for (const { property, required, enum: choices } of toolFlags(name))
      if (required && choices) assert.ok(sample?.[property], `${name}: ${property} needs a cli.sample, not the first choice`);
    assert.doesNotMatch(toolExample(name), /--(mode now|status none|decision proposed|state undecided)\b/, name);
  }
});

test("reels tools and the help show the same effects as MCP", async () => {
  const context = { builtinSummaries: [], builtinCommands: [], helpUsage: "" };
  const run = (...args: string[]) => runToolsCommand(args, { signal: new AbortController().signal }, context);
  const { tools } = run().data as { tools: { name: ToolName; destructive?: true; openWorld?: true }[] };
  for (const { name, destructive, openWorld } of tools) {
    const detail = run(name).data as typeof tools[number];
    const expected = { destructive: undefined, openWorld: undefined, ...annotationsOf(name) };
    assert.deepEqual({ destructive, openWorld }, expected, name);
    assert.deepEqual({ destructive: detail.destructive, openWorld: detail.openWorld }, expected, `tools ${name}`);
    const [title] = run("--plain", name).raw!.split("\n");
    assert.equal(/\bdestructive\b/.test(title), destructive === true, title);
    assert.equal(/\bopen-world\b/.test(title), openWorld === true, title);
  }
  // Source cards disappear into the target.
  assert.equal(annotationsOf("reels_merge_projects").destructive, true);
});

test("a command that writes a result file is no read", () => {
  // Like `--out` of an image tool: the answer itself, saved to a new file that the caller names.
  const answers = ["workflow experience-media"];
  const found = commandActions.filter(({ options, readOnly }) => readOnly === true && ["out", "output-path", "destination"].some((flag) => flag in options));
  assert.deepEqual(found.map(({ command }) => command), answers);
});

test("the whole tool list is short enough to read, and one group has nothing else in it", () => {
  const context = { builtinSummaries, builtinCommands, helpUsage: "" };
  const run = (...args: string[]) => runToolsCommand(args, { signal: new AbortController().signal }, context).data as Record<string, unknown>;
  // An agent's shell tool cuts at 30,000 characters, less what the shell adds. A tool takes about 180.
  const all = run();
  const { length } = JSON.stringify({ ok: true, data: all });
  assert.ok(length < 28_000, `${length} characters: shorten a summary`);
  assert.deepEqual(Object.keys(all), ["guidance", "builtins", "count", "tools", "groups"]);
  assert.deepEqual(Object.keys(run("--group", "render")), ["group", "count", "tools"]);
  for (const name of toolNames) {
    const { summary } = record(name);
    assert.ok(summary.length <= 60 && /^\S.*\.$/.test(summary), `${name}: one short sentence`);
  }
  assert.equal(new Set(toolNames.map((name) => record(name).summary)).size, toolNames.length, "no two tools read alike");
});

test("a shorter form of a long answer is a call the tool accepts", () => {
  for (const name of toolNames) {
    const { cli, input, readOnly } = record(name);
    for (const values of cli?.smaller ?? []) {
      assert.ok(readOnly, name);
      assert.ok(input.safeParse(values).success, name);
      assertRead(smallerCall(name, {})!, name);
      // The last of them has nothing shorter to offer.
      assert.equal(smallerCall(name, Object.assign({}, ...cli!.smaller!)), undefined, name);
    }
  }
});

test("a tool with a shorter view answers with it by default, and its example names it", () => {
  let checked = 0;
  for (const name of toolNames) {
    const [first] = record(name).cli?.smaller ?? [];
    // A page is the caller's choice; another view of the same list is what to copy.
    if (!first || Object.keys(first).every((key) => key === "limit")) continue;
    checked++;
    const flags = Object.entries(first).map(([key, value]) => `--${propertyFlag(key)} ${value}`).join(" ");
    assert.equal(toolExample(name), `reels ${toolSlug(name)} ${flags}`, name);
    // A call that names no view has the short one, so what is left to add is a page. The view is named with it, for an
    // app that still answers in full.
    assert.ok(smallerCall(name, {})?.startsWith(`reels ${toolSlug(name)} ${flags} --`), name);
  }
  assert.ok(checked >= 1);
});

/** Compares the tools that break a rule with the ones that did before the rule. */
const onlyThese = (found: string[], known: string, rule: string) =>
  assert.deepEqual(found.sort(), known.trim().split(/\s+/).sort(), rule);

test("a new tool's name starts with one of the shared verbs", () => {
  const verbs = /^(list|get|create|update|set|remove|start|cancel)-/;
  onlyThese(
    toolNames.map(toolSlug).filter((slug) => !verbs.test(slug)),
    `edits-status edits-ax-tree edits-ax-find edits-ax-press edits-ax-set-value edits-menu edits-screenshot
     edits-open-project edits-import-media edits-clip-list edits-clip-trim edits-clip-mute edits-text-add edits-text-set
     edits-audio-search edits-audio-add edits-audio-volume edits-audio-segment edits-export
     form-wait form-artifact form-create form-get form-save form-results form-media form-apply form-open form-sync
     forms-list open-input-form
     photos-status photos-find photos-search photos-search-page photos-index photos-groups photos-group photos-inspect
     photos-catalog photos-catalog-select photos-catalog-verify import-photos-bundle import-photos-video
     refresh-youtube-metrics refresh-instagram-insights sync-planning convert-gif cleanup-icloud-download-copy
     icloud-status run-analysis-selection search-analysis correct-analysis publish-instagram publish-blog
     extract-blog-reference link-blog-reference unlink-blog-reference run-schedule-now merge-projects link-project-edit
     scan-orphan-edits upsert-content decide-pitch open-project import-video preview-frame transcribe-audio
     transcribe-episode`,
    "Start the name with list, get, create, update, set, remove, start or cancel.",
  );
});

test("a new command that is no tool is a noun with verbs", () => {
  const known = commandRecords.map(({ name }) => name);
  const working = builtins.filter(({ name, summary, aboutCli }) => summary && !aboutCli && !["status", "doctor"].includes(name));
  assert.deepEqual(working.map(({ name }) => name), known, "commandRecords above has every record");
  onlyThese(
    commandActions.filter(({ word }) => word === "").map(({ command }) => command),
    "prepare-media work-copy collect-instagram-insights report",
    "Give the command action words: reels <noun> <verb>.",
  );
});

test("a command that reads one thing takes its id without a flag, and a write never does", () => {
  for (const { command, options, readOnly } of commandActions) {
    const required = Object.entries(options).filter(([, option]) => option.required);
    const one = readOnly === true && required.length === 1 && /(^|-)id$/.test(required[0][0]);
    const alone = Object.entries(options).filter(([, { positional }]) => positional);
    assert.deepEqual(alone.map(([name]) => name), one ? [required[0][0]] : [], `${command}: positional`);
  }
});

test("a new field uses the shared name for what it means", () => {
  const sharedNames: Record<string, string[]> = {
    sourcePath: ["file", "filePath", "src", "source", "inputPath", "videoPath", "videoFile"],
    outputPath: ["out", "output", "outPath", "outFile", "outputFile", "dest", "destination"],
    date: ["day", "localDate"],
    limit: ["count", "max", "maxResults", "size", "pageSize"],
    offset: ["skip", "page", "cursor"],
    dryRun: ["simulate", "whatIf", "preview"],
  };
  const shared = new Map(Object.entries(sharedNames).flatMap(([name, others]) => others.map((other) => [other, name])));
  onlyThese(
    toolNames.flatMap((name) =>
      toolFlags(name).flatMap(({ property }) => (shared.has(property) ? [`${toolSlug(name)}:${property}`] : [])),
    ),
    `transcribe-audio:filePath create-clip-upload-bundle:videoPath photos-catalog:localDate
     photos-catalog-select:localDate photos-catalog-verify:localDate photos-search:pageSize photos-search-page:pageSize
     photos-inspect:pageSize photos-inspect:page`,
    [...shared].map(([other, name]) => `${other} is ${name}`).join(", "),
  );
  // The commands that are no tools: --out is the CLI's own name for a result file, and --file of the records is JSON input.
  const flags = new Map([...shared].map(([other, name]) => [propertyFlag(other), propertyFlag(name)]));
  flags.delete("out");
  onlyThese(
    commandActions.flatMap(({ command, options }) =>
      Object.keys(options).flatMap((flag) => (flags.has(flag) ? [`${command.replace(" ", "/")}:${flag}`] : [])),
    ),
    `prepare-media:destination work-copy:destination work-copy:file blog-outreach/ingest:file blog-outreach/score:file
     warehouse/ingest-ref:file warehouse/log-decision:file warehouse/log-failure:file collect-instagram-insights:source`,
    [...flags].map(([other, name]) => `--${other} is --${name}`).join(", "),
  );
});

test("every flag says what it is for", () => {
  // An id has its text from the kind it names, and an older form names the flag to use.
  const silent = toolNames.flatMap((name) =>
    toolFlags(name).flatMap(({ flag, description, idKind, replacedBy }) =>
      description || idKind || replacedBy ? [] : [`${toolSlug(name)} ${flag}`],
    ),
  );
  assert.deepEqual(silent, [], "Describe the field in the input schema with .describe().");
});

test("no flag takes a secret", () => {
  const secret = /token|password|passphrase|secret|api-?key|credential/i;
  const flags = [
    ...toolNames.flatMap((name) => toolFlags(name).map(({ flag }) => `${toolSlug(name)} ${flag}`)),
    ...builtins.flatMap(({ name, completions }) => (completions?.() ?? []).map((word) => `${name} ${word}`)),
  ];
  assert.deepEqual(flags.filter((flag) => flag.includes("--") && secret.test(flag.split("--")[1])), []);
});

test("--dry-run changes nothing, apart from the one tool that says what it does", () => {
  let checked = 0;
  for (const { name, actions } of [autopilot, blogOutreach, briefingDraft, store])
    for (const [action, { options, readOnly }] of Object.entries<{ options: object; readOnly: unknown }>(actions)) {
      if (!Object.hasOwn(options, "dry-run")) continue;
      // The Bun program of blog-outreach reads its own arguments, and its tests cover the dry runs.
      if (name === blogOutreach.name) continue;
      checked++;
      assert.ok(typeof readOnly === "function" && readOnly({ "dry-run": true }) === true, `${name} ${action}`);
    }
  assert.ok(checked >= 4);
  const outside = toolNames.filter((name) => toolFlags(name).some(({ property }) => property === "dryRun") && record(name).effects?.openWorld);
  assert.deepEqual(outside, ["reels_publish_instagram"]);
  assert.match(record("reels_publish_instagram").description, /--dry-run exports and fills the actual share window/);
});

test("only outcome.ts turns a failure into an exit code", async () => {
  const files = async (folder: string) =>
    (await readdir(folder, { recursive: true })).filter((file) => /\.m?ts$/.test(file)).map((file) => `${folder}/${file}`);
  const problems: string[] = [];
  const number = /\bexitCode *[:=] *\d|\bprocess\.exit\(\d/;
  // Programs of their own: the CLI starts them, or the app does, and none of these numbers is an exit code of reels.
  const children = [
    "src/engine/render/main.ts",
    "src/backend/warehouse/readers/snapshot.ts",
    "src/agent/cli/offline/warehouse-query-worker.ts",
  ];
  for (const layer of ["shared", "domain", "engine", "backend", "middleware", "agent/cli"])
    for (const file of await files(`src/${layer}`)) {
      const text = await readFile(file, "utf8");
      if (layer !== "agent/cli" && /\bexitCodes\b/.test(text)) problems.push(file);
      if (number.test(text) !== children.includes(file)) problems.push(file);
    }
  assert.deepEqual(problems, [], "Throw an ErrorKind, or take the number from exitCodes.");
});

test("every rule in docs/cli-rules.md names the check that enforces it", async () => {
  const rules = [...(await readFile("docs/cli-rules.md", "utf8")).matchAll(/^\*\*R(\d+)\. .+$/gm)];
  assert.deepEqual(rules.map(([, number]) => Number(number)), Array.from({ length: rules.length }, (_, index) => index + 1));
  assert.ok(rules.length >= 20);
  for (const [text, number] of rules) {
    const check = text.split("검사: ")[1];
    assert.ok(check, `R${number}`);
    const files = [...check.matchAll(/`((?:tests|scripts)\/[^`]+)`/g)].map(([, file]) => file);
    assert.ok(files.length, `R${number}: name the test file`);
    for (const file of files) assert.ok(existsSync(file), `R${number}: ${file}`);
  }
});

test("the read after a failure is the one that holds the answer", () => {
  const next = (name: ToolName, code: string, input: Record<string, unknown>) => guidance(code, input, name).next;
  const afterWrite = (name: ToolName, input: Record<string, unknown> = {}) => inFlight(name, input).next;
  const card = { projectId: "content:sample" };
  // Revisions
  assert.deepEqual(next("reels_sync_planning", "STALE_PLANNING", {}), ["reels get-planning"]);
  for (const name of ["reels_run_analysis_selection", "reels_update_analysis_selection"] as const)
    assert.deepEqual(next(name, "STALE_SELECTION", card), ["reels get-analysis-selection --project-id content:sample"]);
  assert.deepEqual(next("reels_set_publication", "STALE_DASHBOARD", card), ["reels get-content --project-id content:sample"]);
  assert.deepEqual(next("reels_merge_projects", "STALE_DASHBOARD", { targetId: "a", sourceIds: ["b"] }), ["reels get-content --project-id a"]);
  assert.deepEqual(next("reels_upsert_content", "STALE_DASHBOARD", { content: { id: "a" } }), ["reels list-projects --view summary --query a"]);
  assert.deepEqual(next("reels_start_icloud_delivery", "STALE_DASHBOARD", card), ["reels get-content --project-id content:sample"]);
  // A result that may exist
  assert.deepEqual(afterWrite("reels_cancel_slowmo", { jobId: "j" }), ["reels get-slowmo-job --job-id j"]);
  assert.deepEqual(afterWrite("reels_edits_open_project", { projectId: "p" }), ["reels edits-status"]);
  assert.deepEqual(afterWrite("reels_set_youtube_watch"), ["reels get-youtube-metrics"]);
  assert.deepEqual(afterWrite("reels_photos_catalog_select", { localDate: "2026-01-15" }), ["reels photos-catalog --local-date 2026-01-15"]);
  assert.deepEqual(afterWrite("reels_start_icloud_delivery", card), ["reels get-app-state"]);
  assert.deepEqual(afterWrite("reels_start_slowmo", { outputPath: "/abs/out.mov" }), ["reels get-app-state"]);
  assert.deepEqual(afterWrite("reels_publish_instagram", card), ["reels publish-instagram --mode status --project-id content:sample"]);
  // The import makes a new project; the reused one does not say whether it did.
  assert.deepEqual(afterWrite("reels_import_video", { reuse: { projectId: "p" } }), ["reels list-projects --view summary"]);
  // Nothing in the app lists these, so there is no command to run.
  for (const name of ["reels_convert_gif", "reels_transcribe_audio", "reels_create_clip_upload_bundle"] as const) {
    const { next, hint } = inFlight(name, { outputPath: "/abs/out" });
    assert.equal(next, undefined, name);
    assert.match(hint!, /outputPath|folder/, name);
  }
});
