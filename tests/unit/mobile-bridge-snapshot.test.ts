import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { startMcpHttpServer } from "../../src/agent/mcp/http";
import { createAgentDispatch, type AgentPorts } from "../../src/agent/tools";
import { workflowSnapshotVersion } from "../../packages/briefing/model";
import type { Dashboard, Project } from "../../src/domain/content/project";
import type { RunRecord } from "../../src/domain/content/project-progress";
import { emptyPlanning } from "../../src/domain/planning/planning";

// The bridge turns the app's whole project list into the site's snapshot once a minute, unwatched. A snapshot made from
// a summary would have no files, dates and links and would replace the good one on the site, so the bridge names the
// view it needs and never depends on the app's default.

const project = (id: string, resources: Project["resources"]): Project =>
  ({ id, title: id, date: "2026-11-17", stage: "editing", nextAction: "", publicURL: "", shared: false, resources });

const run: RunRecord = {
  runId: "run", projectId: "second", channel: "blog", origin: "runtime", title: "Run", definition: "builtin:blog",
  definitionId: "blog", definitionTitle: "블로그", status: "waiting", stage: "draft", stepId: "draft", stepTitle: "초안 쓰기",
  waitingOn: "input", blockedReason: null, workspace: "/synthetic", createdAt: "2026-11-17T09:00:00.000Z",
  updatedAt: "2026-11-17T09:00:00.000Z",
};

async function setUp(t: TestContext) {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), "reels-bridge-")));
  t.after(() => rm(home, { recursive: true, force: true }));
  const files = await Promise.all(["one.mov", "two.mov", "three.md"].map(async (name) => {
    const file = path.join(home, name);
    await writeFile(file, "synthetic");
    return file;
  }));
  const dashboard: Dashboard = { schemaVersion: 1, updatedAt: "2026-11-17T10:00:00.000Z", projects: [
    project("first", [{ role: "footage", path: files[0], label: "a" }, { role: "footage", path: files[1], label: "b" }]),
    project("second", [{ role: "document", path: files[2], label: "c" }]),
    project("third", []),
  ] };
  return { home, dashboard };
}

type View = { view: "summary" | "full" };

/** The app as the bridge sees it. `answerWith` turns the arguments of a list call into the view the app answers with. */
async function openApp(t: TestContext, dashboard: Dashboard, answerWith: (args: Partial<View>) => View) {
  const asked: unknown[] = [];
  const dispatch = createAgentDispatch({
    session: { context: {} },
    editor: { busy: false, activeJobs: () => [], runtime: async () => ({}), list: async () => [] },
    dashboard: async () => dashboard,
    planning: { get: async () => emptyPlanning() },
    runRecords: async () => [run],
  } as unknown as AgentPorts);
  const server = await startMcpHttpServer({
    port: 0,
    workflow: async () => ({}),
    dispatch: async (name, args) => {
      if (name !== "reels_list_projects") return dispatch(name, args);
      asked.push(args);
      return dispatch(name, answerWith(args as Partial<View>));
    },
  });
  t.after(() => server.close());
  return { url: server.url, asked };
}

/** The site's side of the bridge API, holding the last snapshot it accepted. */
async function openSite(t: TestContext) {
  const uploads: any[] = [];
  const held = () => uploads.at(-1) ?? { contents: [], assets: [] };
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url!, "http://site");
    let text = "";
    for await (const chunk of request) text += chunk;
    const answer = (value: unknown) => response.setHeader("Content-Type", "application/json").end(JSON.stringify(value));
    if (request.method === "PUT" && pathname === "/api/bridge/snapshot") {
      const body = JSON.parse(text);
      uploads.push(body);
      return answer({ contents: body.contents.length, assets: body.assets.length });
    }
    if (pathname === "/api/bridge/heartbeat") {
      return answer({ sourceRevision: held().sourceRevision ?? null, snapshotVersion: workflowSnapshotVersion });
    }
    if (pathname === "/api/briefing") return answer({ ...held(), syncedAt: "2026-11-17T10:00:00.000Z" });
    return answer({ jobs: [] });
  });
  // No control socket: the bridge falls back to plain requests.
  server.on("upgrade", (_request, socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, uploads };
}

/** Runs the real script until it has reported one finished round, and returns what it printed and reported. */
async function oneRound(t: TestContext, home: string, app: string, site: string) {
  const root = path.join(home, "profile/mobile-bridge");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const key = path.join(home, "bridge.key");
  await writeFile(key, "synthetic-key", { mode: 0o600 });
  const bridge = spawn(process.execPath, [path.resolve("scripts/mobile-briefing/bridge.mjs")], {
    env: {
      PATH: process.env.PATH, HOME: home, TMPDIR: process.env.TMPDIR, REELS_USER_DATA: path.join(home, "profile"),
      REELS_BRIDGE_URL: site, REELS_BRIDGE_KEY_FILE: key, REELS_BRIDGE_DATA_DIR: root, REELS_MCP_URL: app,
    },
  });
  const ended = new Promise((resolve) => bridge.once("close", resolve));
  t.after(async () => {
    bridge.kill("SIGKILL");
    await ended;
  });
  let printed = "";
  bridge.stdout.on("data", (chunk) => (printed += chunk));
  bridge.stderr.on("data", (chunk) => (printed += chunk));
  for (let waited = 0; waited < 60_000; waited += 50) {
    const status = JSON.parse(await readFile(path.join(root, "status.json"), "utf8").catch(() => "null"));
    // `contentCount` is the last thing a round learns.
    if (status?.connected && status.contentCount !== null) {
      bridge.kill("SIGTERM");
      await ended;
      return { status, printed };
    }
    assert.equal(bridge.exitCode, null, printed);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`The bridge reported nothing: ${printed}`);
}

for (const byDefault of ["full", "summary"] as const) {
  test(`the bridge uploads every card, file and workflow of an app whose default view is ${byDefault}`, async (t) => {
    const { home, dashboard } = await setUp(t);
    const app = await openApp(t, dashboard, ({ view = byDefault }) => ({ view }));
    const site = await openSite(t);
    const { status, printed } = await oneRound(t, home, app.url, site.url);
    assert.deepEqual(app.asked, [{ view: "full" }], printed);
    assert.equal(site.uploads.length, 1, printed);
    const [{ contents, assets, sourceRevision }] = site.uploads;
    assert.deepEqual(contents.map(({ id, workflow }: { id: string; workflow?: unknown }) => [id, Boolean(workflow)]),
      [["first", false], ["second", true], ["third", false]]);
    assert.deepEqual(assets.map(({ contentId, available }: { contentId: string; available: boolean }) => [contentId, available]),
      [["first", true], ["first", true], ["second", true]]);
    assert.deepEqual([status.localRevision, status.acceptedRevision], [sourceRevision, sourceRevision]);
    assert.ok(status.projectedAt);
  });
}

test("a summary uploads nothing, and the log says why", async (t) => {
  const { home, dashboard } = await setUp(t);
  const app = await openApp(t, dashboard, () => ({ view: "summary" }));
  const site = await openSite(t);
  const { status, printed } = await oneRound(t, home, app.url, site.url);
  assert.equal(app.asked.length, 1, printed);
  assert.deepEqual(site.uploads, [], printed);
  assert.match(printed, /answers list_projects with a summary by default/);
  assert.deepEqual([status.localRevision, status.projectedAt], [null, null]);
});
