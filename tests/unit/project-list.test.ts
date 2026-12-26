import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { run } from "../../src/agent/cli/run";
import { createAgentDispatch, type AgentPorts } from "../../src/agent/tools";
import type { Dashboard, Project } from "../../src/domain/content/project";
import type { RunRecord } from "../../src/domain/content/project-progress";
import { projectState } from "../../src/domain/content/project-state";
import { publicationChannels } from "../../src/domain/content/publications";
import type { InstagramSnapshot } from "../../src/domain/insights/instagram-insights";
import { startAgentSocket } from "../../src/middleware/agent/agent-socket";

// `list-projects` had grown past 400,000 characters, which a shell tool cuts. It now answers with a summary unless the
// full view is named. A summary has to stay readable whole on a board larger than the real one and still answer what
// the long list was read for.

const revision = "2026-12-01T00:00:00.000Z";
const number = (n: number) => String(n).padStart(3, "0");
const at = (minute: number) => new Date(Date.parse("2026-11-01T00:00:00Z") + minute * 60_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stages = ["done", "review", "editing", "idea", "captured", "selected"] as const;

/** 300 cards with 40-character titles, three channels each and the long fields of a real card. */
const cards = Array.from({ length: 300 }, (_, n): Project => ({
  id: `content:sample-${number(n)}-card`,
  title: `${number(n)} ${"가나다라마바사아자차".repeat(4)}`.slice(0, 40),
  date: "2026-11-02",
  stage: stages[n % stages.length],
  nextAction: "Next step ".repeat(20),
  publicURL: "",
  shared: false,
  localNotes: "Private note ".repeat(40),
  resources: [{ role: "footage", path: `/synthetic/${n}.mov`, label: "source" }],
  ...(n % 10 === 0 ? { priority: n } : {}),
  publications: publicationChannels.slice(0, 3).map((channel) => ({ channel, status: "planned" as const, url: "" })),
}));
const dashboard: Dashboard = { schemaVersion: 1, projects: cards, updatedAt: revision };
const edits = Array.from({ length: 300 }, (_, n) => ({ id: uuid(n), name: `Clip ${number(n)}.mov`, updatedAt: at(n) }));
const openRun = (n: number): RunRecord => ({
  runId: `run-${n}`, projectId: cards[n * 6 + 1].id, channel: "blog", origin: "runtime", title: "Run",
  definition: "builtin:blog", definitionId: "blog", definitionTitle: "블로그", status: "blocked", stage: "draft", stepId: "draft",
  stepTitle: "초안 쓰기", waitingOn: null, blockedReason: "A long reason\n".repeat(30), workspace: "/synthetic", createdAt: revision,
  updatedAt: revision,
});
const runs = Array.from({ length: 30 }, (_, n) => openRun(n));
const snapshot = {
  completedAt: revision,
  ownedMediaCount: 60,
  account: { mediaCount: 60 },
  media: Array.from({ length: 60 }, (_, n) => ({
    id: String(n), permalink: `https://www.instagram.com/reel/code${number(n)}/`, mediaType: "VIDEO", mediaProductType: "REELS",
    publishedAt: at(n), captionHead: "Caption ".repeat(6), metrics: [],
  })),
} as unknown as InstagramSnapshot;

function ports(over: Partial<AgentPorts> = {}, board = dashboard) {
  return {
    dashboard: async () => board,
    editor: { list: async () => edits },
    latestInstagramSnapshot: async () => snapshot,
    runRecords: async () => runs,
    ...over,
  } as unknown as AgentPorts;
}
type Dispatch = (name: string, args: any) => Promise<any>;
const dispatcher = (value = ports()) => createAgentDispatch(value) as Dispatch;

/** The CLI against an app on a temporary profile. */
async function openApp(t: TestContext, dispatch: Dispatch = dispatcher()) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-lists-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sent: unknown[] = [];
  t.after(await startAgentSocket(root, async (name, args) => {
    sent.push(args);
    return dispatch(name, args);
  }));
  const reels = async (...args: string[]) => {
    let stdout = "";
    const code = await run(args, {
      stdin: () => Readable.from([]),
      stdout: (text) => (stdout += text),
      stderr: () => {},
      env: { REELS_USER_DATA: root },
      cwd: () => root,
    });
    return { code, stdout, document: JSON.parse(stdout) };
  };
  return { reels, sent };
}
/** A command the CLI suggested, as argv. The suggestions here have no quoted words. */
const argv = (command: string) => command.split(" ").slice(1);

test("without a view the list is the summary, over MCP and the CLI", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-02T03:00:00.000Z") });
  const dispatch = dispatcher();
  const answer = await dispatch("reels_list_projects", {});
  assert.equal(answer.view, "summary");
  assert.equal(answer.dashboard.projects.length, 100);
  assert.equal(JSON.stringify(answer), JSON.stringify(await dispatch("reels_list_projects", { view: "summary" })));
  // A query or a page does not change the view.
  assert.equal((await dispatch("reels_list_projects", { query: "sample-00", limit: 3 })).view, "summary");
  const { reels } = await openApp(t);
  const { stdout, document } = await reels("list-projects");
  assert.ok(stdout.length < 30_000, String(stdout.length));
  assert.ok(!Object.hasOwn(document, "warnings"));
  assert.equal(JSON.stringify(document.data), JSON.stringify(answer));
});

test("the full view is the list as it was before the summary, byte for byte", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-02T03:00:00.000Z") });
  const answer = await dispatcher()("reels_list_projects", { view: "full" });
  assert.deepEqual(Object.keys(answer), ["instagramReels", "editorProjects", "dashboard", "projectStates", "projectStatesAt", "projectProgress"]);
  assert.equal(JSON.stringify(answer.dashboard), JSON.stringify(dashboard));
  assert.equal(JSON.stringify(answer.editorProjects), JSON.stringify(edits));
  assert.equal(JSON.stringify(answer.projectStates), JSON.stringify(cards.map((card) => projectState(card))));
  assert.equal(answer.instagramReels.items.length, 60);
  assert.equal(answer.instagramReels.items[0].captionHead, "Caption ".repeat(6));
  assert.equal(answer.projectProgress.length, 30);
  // A run whose card is gone stays, as before.
  const orphan = await dispatcher(ports({ runRecords: async () => [{ ...openRun(0), projectId: "gone" }] }))("reels_list_projects", { view: "full" });
  assert.equal(orphan.projectProgress.length, 1);
});

test("a summary of a large board is short, and the first page has the work that is open", async (t) => {
  const { reels } = await openApp(t);
  const { code, stdout, document } = await reels("list-projects", "--view", "summary");
  assert.equal(code, 0, stdout);
  assert.ok(stdout.length < 30_000, String(stdout.length));
  assert.ok(!Object.hasOwn(document, "warnings"));
  const { data } = document;
  assert.equal(data.view, "summary");
  assert.equal(data.dashboard.updatedAt, revision);
  assert.deepEqual([data.dashboard.projects.length, data.dashboard.total, data.dashboard.nextOffset], [100, 300, 100]);
  assert.ok(data.dashboard.projects.every(({ state }: { state: string }) => state !== "complete"));
  assert.deepEqual([data.editorProjects.length, data.editorProjectsTotal, data.editorProjects[0].id], [10, 300, uuid(299)]);
  assert.deepEqual([data.instagramReels.items.length, data.instagramReels.total, data.instagramReels.status], [10, 60, "available"]);
  assert.equal(data.instagramReels.items[0].shortcode, "code059");
  assert.ok(!Object.hasOwn(data.instagramReels.items[0], "captionHead"));
  assert.doesNotMatch(stdout, /Private note|\/synthetic|Next step/);
});

test("the pages of a summary hold every card once and agree with the full list", async () => {
  const dispatch = dispatcher();
  const full = await dispatch("reels_list_projects", { view: "full" });
  const states = new Map(full.projectStates.map((state: { id: string }) => [state.id, state]));
  const seen: any[] = [];
  for (let offset: number | null = 0; offset !== null; ) {
    const { dashboard: page }: any = await dispatch("reels_list_projects", { view: "summary", limit: 70, offset });
    seen.push(...page.projects);
    offset = page.nextOffset;
  }
  assert.deepEqual(seen.map(({ id }) => id).sort(), cards.map(({ id }) => id).sort());
  for (const card of seen) {
    const { state, needsUserReview } = states.get(card.id) as { state: string; needsUserReview: boolean };
    assert.deepEqual([card.state, card.needsUserReview ?? false], [state, needsUserReview], card.id);
  }
  const past = await dispatch("reels_list_projects", { view: "summary", offset: 300 });
  assert.deepEqual([past.dashboard.projects.length, past.dashboard.total, past.dashboard.nextOffset], [0, 300, null]);
});

test("a summary card says where it stands, and only what there is to say", async () => {
  const card = (id: string, more: Partial<Project>): Project =>
    ({ id, title: id, date: "2026-11-02", stage: "editing", nextAction: "", publicURL: "", shared: false, ...more });
  const run = (projectId: string, more: Partial<RunRecord>): RunRecord => ({ ...openRun(0), projectId, blockedReason: null, ...more });
  const board: Dashboard = { schemaVersion: 1, updatedAt: revision, projects: [
    card("done", { stage: "done" }),
    card("plain", {}),
    card("first", { priority: 1 }),
    card("booked", { stage: "review", publications: [{ channel: "naver-clip", status: "scheduled", url: "", scheduledAt: "2026-01-01T09:00:00+09:00" }] }),
    card("draft", { kind: "operation", stage: "published", publications: [
      { channel: "instagram", status: "published", url: "" }, { channel: "blog", status: "draft", url: "" }] }),
    card("posted", { publications: [{ channel: "blog", status: "published", url: "" }, { channel: "youtube", status: "planned", url: "" }] }),
  ] };
  const list = await dispatcher(ports({ runRecords: async () => [
    run("plain", { status: "waiting", waitingOn: "input" }),
    run("first", { status: "ready" }),
    // The blog is out, so its run says nothing about the work that is left.
    run("posted", { status: "waiting", waitingOn: "input" }),
  ] }, board))("reels_list_projects", { view: "summary" });
  assert.deepEqual(list.dashboard.projects, [
    { id: "posted", title: "posted", stage: "editing", state: "channel_pending", channels: { blog: "published", youtube: "planned" } },
    { id: "draft", title: "draft", stage: "published", state: "channel_pending", kind: "operation", needsUserReview: true,
      channels: { instagram: "published", blog: "draft" } },
    { id: "first", title: "first", stage: "editing", state: "in_progress", priority: 1 },
    { id: "plain", title: "plain", stage: "editing", state: "in_progress", progress: "블로그 · 초안 쓰기 · 입력 대기" },
    { id: "booked", title: "booked", stage: "review", state: "scheduled", scheduledPast: ["naver-clip"], channels: { "naver-clip": "scheduled" } },
    { id: "done", title: "done", stage: "done", state: "complete" },
  ]);
  const blocked = (await dispatcher()("reels_list_projects", { view: "summary" })).dashboard.projects.find((c: any) => c.progress);
  assert.ok(blocked.progress.length <= 120 && blocked.progress.endsWith("…") && !blocked.progress.includes("\n"));
});

test("a query finds a card past the first page, by id or title, in either Unicode form", async (t) => {
  const { reels } = await openApp(t);
  const first = (await reels("list-projects", "--view", "summary")).document.data.dashboard.projects.map((c: any) => c.id);
  const done = cards[294];
  assert.equal(done.stage, "done");
  assert.ok(!first.includes(done.id));
  for (const query of [done.id, "SAMPLE-294", "294 가나", "294 가나".normalize("NFD")]) {
    const { data } = (await reels("list-projects", "--view", "summary", "--query", query)).document;
    assert.deepEqual([data.dashboard.projects.map((c: any) => c.id), data.dashboard.total, data.dashboard.nextOffset], [[done.id], 1, null], query);
  }
  const clip = (await reels("list-projects", "--view", "summary", "--query", "clip 007")).document.data;
  assert.deepEqual([clip.dashboard.total, clip.editorProjectsTotal, clip.editorProjects.map((e: any) => e.id)], [0, 1, [uuid(7)]]);
  const none = (await reels("list-projects", "--view", "summary", "--query", "nothing like it")).document.data;
  assert.deepEqual([none.dashboard.total, none.dashboard.updatedAt], [0, revision]);
  // The full view narrows every list of the cards alike and gains no field.
  const full = (await reels("list-projects", "--view", "full", "--query", "sample-00", "--limit", "3", "--offset", "1")).document.data;
  const ids = cards.slice(1, 4).map(({ id }) => id);
  assert.deepEqual(full.dashboard, { ...dashboard, projects: cards.slice(1, 4) });
  assert.deepEqual(full.projectStates.map((s: any) => s.id), ids);
  assert.deepEqual(full.projectProgress.map((p: any) => p.projectId), [ids[0]]);
  assert.equal((await reels("list-projects", "--query", " ")).code, 2);
});

test("an answer too long for a shell tool says so first and names a call that is not", async (t) => {
  const { reels, sent } = await openApp(t);
  const { stdout, document } = await reels("list-projects", "--view", "full");
  assert.deepEqual(Object.keys(document), ["ok", "tool", "warnings", "data"]);
  assert.equal(document.warnings.length, 1);
  assert.equal(document.warnings[0].code, "LARGE_OUTPUT");
  assert.ok(document.warnings[0].message.includes(String(JSON.stringify({ ok: true, tool: document.tool, data: document.data }).length)));
  assert.ok(stdout.indexOf(document.warnings[0].use) < 500);
  assert.equal(document.warnings[0].use, "reels list-projects --view summary");
  assert.ok(!Object.hasOwn((await reels(...argv(document.warnings[0].use))).document, "warnings"));
  // What the call already asked for stays; a summary that is still too long gets a page.
  const [full] = (await reels("list-projects", "--view", "full", "--limit", "200")).document.warnings;
  assert.equal(full.use, "reels list-projects --view summary --limit 200");
  for (const [view, use] of [[["--view", "summary"], "reels list-projects --view summary --limit 50"], [[], "reels list-projects --view summary --limit 50"]] as const) {
    const [wide] = (await reels("list-projects", ...view, "--limit", "300")).document.warnings;
    assert.equal(wide.use, use);
    assert.ok(!Object.hasOwn((await reels(...argv(wide.use))).document, "warnings"));
  }
  // The CLI adds no view of its own: an app from before the option refuses one and still answers this.
  sent.length = 0;
  await reels("list-projects");
  assert.deepEqual(sent, [{}]);
});

test("an app that still answers with the full list gets the summary from the call in use", async (t) => {
  // The CLI is replaced before the app: until the app is, a call without a view is answered in full.
  const dispatch = dispatcher();
  const { reels } = await openApp(t, (name, args) => dispatch(name, { view: "full", ...args }));
  for (const page of [[], ["--limit", "50"], ["--limit", "300"]]) {
    const { document } = await reels("list-projects", ...page);
    assert.ok(!Object.hasOwn(document.data, "view"));
    const next = (await reels(...argv(document.warnings[0].use))).document;
    assert.equal(next.data.view, "summary", document.warnings[0].use);
    assert.ok(!Object.hasOwn(next, "warnings"));
  }
});

test("a long answer of a tool with no shorter form still warns, and a failure has no warnings", async (t) => {
  const { reels } = await openApp(t, async (name) => {
    if (name === "reels_get_planning") return { text: "x".repeat(40_000) };
    throw new Error("EDITOR_BUSY: x");
  });
  const { warnings } = (await reels("get-planning")).document;
  assert.deepEqual([warnings[0].code, Object.hasOwn(warnings[0], "use")], ["LARGE_OUTPUT", false]);
  assert.ok(!Object.hasOwn((await reels("get-app-state")).document, "warnings"));
});

test("an app older than an option says to rebuild it", async (t) => {
  // The wording of the app before 2026-12-26, then of this one.
  const zod = JSON.stringify([{ code: "unrecognized_keys", keys: ["view"], path: [], message: 'Unrecognized key: "view"' }], null, 2);
  for (const message of [zod, 'INVALID_INPUT: Unrecognized key: "view"']) {
    const { reels } = await openApp(t, async () => { throw new Error(message); });
    const { code, document } = await reels("list-projects", "--view", "summary");
    assert.notEqual(code, 0);
    assert.match(document.error.hint, /Rebuild and restart Reels Dashboard/);
    assert.equal(document.error.next, undefined);
    // The same words about something the call did not send are the app's own problem.
    assert.equal((await reels("list-projects")).document.error.hint, undefined);
  }
});

test("the other long lists give a part with the total, and all of it unasked", async (t) => {
  const saved = Array.from({ length: 300 }, (_, n) => ({ kind: "video", id: uuid(n), title: `Clip ${n}.mov`, ownerId: "content:sample" }));
  const insights = {
    connection: null, topics: {}, busy: false, history: [],
    snapshot: { id: uuid(1), media: Array.from({ length: 48 }, (_, n) => ({ id: String(n), text: "x".repeat(1200) })) },
  };
  const asked: unknown[] = [];
  const { reels } = await openApp(t, dispatcher(ports({
    content: { listEdits: async () => saved } as unknown as AgentPorts["content"],
    instagramInsights: { get: async (input: unknown) => (asked.push(input), insights) } as unknown as AgentPorts["instagramInsights"],
  })));
  const all = (await reels("list-project-edits")).document;
  assert.deepEqual(all.data, saved);
  assert.equal(all.warnings[0].use, "reels list-project-edits --limit 100");
  const part = (await reels(...argv(all.warnings[0].use))).document;
  assert.ok(!Object.hasOwn(part, "warnings"));
  assert.deepEqual(part.data, { total: 300, nextOffset: 100, edits: saved.slice(0, 100) });
  assert.deepEqual((await reels("list-project-edits", "--offset", "299")).document.data, { total: 300, nextOffset: null, edits: saved.slice(299) });

  const whole = (await reels("get-instagram-insights")).document;
  assert.deepEqual(whole.data, insights);
  assert.equal(whole.warnings[0].use, "reels get-instagram-insights --limit 10");
  const { data } = (await reels(...argv(whole.warnings[0].use), "--offset", "40", "--snapshot-id", uuid(1))).document;
  assert.deepEqual([data.total, data.nextOffset, data.snapshot.id, data.snapshot.media], [48, null, uuid(1), insights.snapshot.media.slice(40)]);
  assert.deepEqual(asked, [{}, { snapshotId: uuid(1) }]);
});
