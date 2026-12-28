import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createBlogEditRunner,
  parseBlogEditConfig,
  readEditableProjects,
  type EditableProject,
} from "../../scripts/mobile-briefing/blog-edits";
import type { RawRequest } from "../../scripts/mobile-briefing/instructions";
import { fingerprint } from "../../src/backend/blog/blog-markup-source";
import { markupFixture } from "../fixtures/markup-editor";

const ID = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const SITE_SYNC_BYTES = 64 * 1024;
const SECRET = "본문은 로그에 남으면 안 됨";
type Outline = { revision: string; title: string; paragraphs: { id: string; text: string }[] };

const temps: string[] = [];
test.after(async () => {
  for (const dir of temps) await rm(dir, { recursive: true, force: true });
});
async function temp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "bridge-blog-edits-"));
  temps.push(dir);
  return dir;
}

class FakeSite {
  enabled = true;
  syncStatus = 200;
  resultStatus = 200;
  outlines = new Map<string, Outline>();
  queue: Record<string, unknown>[] = [];
  calls: { method: string; route: string; body: any }[] = [];
  results: { id: string; body: any }[] = [];
  request: RawRequest = async (route, init) => {
    const body = JSON.parse(init.body ?? "null");
    this.calls.push({ method: init.method, route, body });
    const reply = (status: number, value: unknown) => ({
      status,
      ok: status === 200,
      json: async () => value,
    });
    if (route === "/api/bridge/blog-edits/sync") {
      assert.equal(init.method, "POST");
      assert.deepEqual(Object.keys(body), ["outlines"]);
      if (Buffer.byteLength(init.body ?? "") > SITE_SYNC_BYTES) return reply(413, {});
      if (this.syncStatus !== 200) return reply(this.syncStatus, {});
      if (!this.enabled) return reply(200, { enabled: false, want: [], edits: [] });
      const ids = body.outlines.map((o: any) => o.contentId);
      for (const id of this.outlines.keys()) if (!ids.includes(id)) this.outlines.delete(id);
      const want = body.outlines
        .filter((o: any) => this.outlines.get(o.contentId)?.revision !== o.revision)
        .map((o: any) => o.contentId);
      return reply(200, { enabled: true, want, edits: this.queue.slice(0, 10) });
    }
    if (route === "/api/bridge/blog-edits/outline") {
      assert.equal(init.method, "PUT");
      const { contentId, ...outline } = body;
      this.outlines.set(contentId, outline);
      return reply(200, { ok: true });
    }
    const id = /^\/api\/bridge\/blog-edits\/([0-9a-f-]{36})\/result$/.exec(route)?.[1];
    assert.ok(id, route);
    if (this.resultStatus === 0) throw new Error("offline");
    if (this.resultStatus === 200) {
      this.results.push({ id, body });
      this.queue = this.queue.filter((e) => e.id !== id);
    }
    return reply(this.resultStatus, {});
  };
  propose(n: number, paragraphId: string, before: string, text: string, contentId = "card") {
    this.queue.push({
      id: ID(n), contentId, paragraphId, baseRevision: "0".repeat(64), before, text,
      origin: "mobile", createdAt: "2026-12-22T00:00:00.000Z",
    });
  }
  count = (route: string) => this.calls.filter((c) => c.route.endsWith(route)).length;
}

async function setup(config: unknown = { enabled: true }) {
  const root = await temp();
  const manuscript = await markupFixture(await temp());
  if (config !== undefined)
    await writeFile(path.join(root, "blog-edits.json"), JSON.stringify(config));
  const site = new FakeSite();
  const logs: string[] = [];
  const kicks: string[] = [];
  const projects: EditableProject[] = [{ id: "card", title: "Card", config: manuscript }];
  const source = { projects: async () => projects };
  const make = () =>
    createBlogEditRunner({
      root,
      request: site.request,
      projects: () => source.projects(),
      log: (m) => logs.push(m),
      kick: async (label) => void kicks.push(label),
    });
  return {
    root, site, logs, kicks, projects, source, make,
    canon: manuscript.canon,
    runner: make(),
    read: () => readFile(manuscript.canon, "utf8"),
    ledger: () => readdir(path.join(root, "blog-edits")).catch(() => [] as string[]),
  };
}

test("the switch is off unless blog-edits.json is exactly right", async () => {
  const off = { enabled: false, readerSyncLabel: null, valid: false };
  for (const raw of [null, [], "x", { enabled: "true" }, { enabled: true, extra: 1 },
    { enabled: true, readerSyncLabel: "a/b" }, { enabled: true, readerSyncLabel: 3 }])
    assert.deepEqual(parseBlogEditConfig(raw), off);
  assert.deepEqual(parseBlogEditConfig({ enabled: true, readerSyncLabel: "com.example.reader" }), {
    enabled: true, readerSyncLabel: "com.example.reader", valid: true,
  });
  for (const config of [undefined, { enabled: false }, { enabled: true, typo: true }]) {
    const s = await setup(config === undefined ? null : config);
    if (config === undefined) await rm(path.join(s.root, "blog-edits.json"));
    await s.runner.tick();
    assert.deepEqual(s.site.calls, []);
  }
});

test("only wanted outlines go up, and never one that shows a local path", async () => {
  const s = await setup();
  const second = await markupFixture(await temp());
  await writeFile(
    second.canon,
    (await readFile(second.canon, "utf8")).replace("Second line", "see side/blog/ notes"),
  );
  s.projects.push({ id: "internal", title: "Internal", config: second });
  await s.runner.tick();
  await s.runner.tick();
  assert.deepEqual(s.site.calls[0].body, {
    outlines: [{ contentId: "card", revision: fingerprint(await s.read()) }],
  });
  assert.equal(s.site.count("/outline"), 1);
  assert.deepEqual(s.site.calls[1].body, {
    contentId: "card",
    revision: fingerprint(await s.read()),
    title: "Example article",
    paragraphs: [
      { id: "P1", bundle: "First", text: "First line" },
      { id: "P2", bundle: "First", text: "Second line" },
    ],
  });
});

test("an old site, a disabled site or an unreadable profile changes nothing", async () => {
  const s = await setup();
  s.site.propose(1, "P2", "Second line", "New");
  const before = await s.read();
  s.site.syncStatus = 404;
  await s.runner.tick();
  s.site.syncStatus = 200;
  s.site.enabled = false;
  await s.runner.tick();
  assert.deepEqual(s.site.calls.map((c) => c.route), Array(2).fill("/api/bridge/blog-edits/sync"));
  s.source.projects = () => Promise.reject(new Error("locked"));
  await s.make().tick();
  assert.equal(s.site.calls.length, 2);
  assert.equal(await s.read(), before);
});

test("a lasting problem is logged once, with its code and without paths, and again when it ends", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const s = await setup();
  const working = s.source.projects;
  const moved = Object.assign(new Error(`Cannot find module '${s.root}'`), { code: "ERR_MODULE_NOT_FOUND" });
  s.source.projects = () => Promise.reject(moved);
  for (let i = 0; i < 5; i++) await s.runner.tick();
  assert.deepEqual(s.logs, ["Blog edit projects unavailable (ERR_MODULE_NOT_FOUND)"]);
  s.source.projects = () => Promise.reject(new Error("PROFILE_MISSING"));
  for (let i = 0; i < 5; i++) await s.runner.tick();
  assert.deepEqual(s.logs.slice(1), ["Blog edit projects unavailable (PROFILE_MISSING)"]);
  s.source.projects = working;
  for (let i = 0; i < 2; i++) await s.runner.tick();
  assert.deepEqual(s.logs.slice(2), ["Blog edit projects RECOVERED"]);
});

test("a manuscript that stays unreadable is logged once", async () => {
  const s = await setup();
  s.projects.push({ id: "gone", title: "Gone", config: { ...s.projects[0].config, canon: path.join(s.root, "gone.md") } });
  for (let i = 0; i < 3; i++) await s.runner.tick();
  assert.deepEqual(s.logs, ["blog outline gone UNREADABLE"]);
  assert.ok(s.site.outlines.has("card"));
});

test("a refused sync is logged once instead of ending in silence", async () => {
  const s = await setup();
  s.site.syncStatus = 500;
  for (let i = 0; i < 3; i++) await s.runner.tick();
  assert.deepEqual(s.logs, ["blog sync HTTP_500"]);
  s.site.syncStatus = 200;
  await s.runner.tick();
  assert.deepEqual(s.logs.slice(1), ["blog sync RECOVERED"]);
});

test("a manuscript list over the site's 64 KiB is cut to fit and the rest is logged", async () => {
  const s = await setup();
  s.site.propose(1, "P2", "Second line", "New");
  const longId = (n: number) => "가".repeat(150) + String(n).padStart(3, "0");
  for (let n = 0; n < 200; n++) s.projects.push({ ...s.projects[0], id: longId(n) });
  await s.runner.tick();
  assert.equal(s.site.results[0]?.body.status, "applied");
  const listed = s.site.calls[0].body.outlines.length;
  assert.ok(listed > 100 && listed < 201, String(listed));
  assert.equal(s.site.outlines.size, listed);
  assert.equal(s.logs[0], `blog sync list OVER_LIMIT ${201 - listed} left out`);
  const logged = s.logs.length;
  await s.runner.tick();
  assert.equal(s.logs.length, logged);
});

test("an applied edit is reported, re-uploaded and wakes the reader sync in the same tick", async () => {
  const s = await setup({ enabled: true, readerSyncLabel: "com.example.reader" });
  s.site.propose(1, "P2", "Second line", SECRET);
  await s.runner.tick();
  const revision = fingerprint(await s.read());
  assert.match(await s.read(), new RegExp(SECRET));
  assert.deepEqual(s.site.results, [{ id: ID(1), body: { status: "applied", resultRevision: revision } }]);
  assert.equal(s.site.outlines.get("card")!.revision, revision);
  assert.equal(s.site.outlines.get("card")!.paragraphs[1].text, SECRET);
  assert.deepEqual(s.kicks, ["com.example.reader"]);
  assert.deepEqual(await s.ledger(), []);
  assert.doesNotMatch(s.logs.join("\n"), new RegExp(SECRET + "|Second line|article\\.md"));
  await s.runner.tick();
  assert.equal(s.kicks.length, 1);
});

test("a conflict is reported without writing, waking or re-uploading", async () => {
  const s = await setup({ enabled: true, readerSyncLabel: "com.example.reader" });
  s.site.propose(1, "P2", "Older line", "New");
  s.site.propose(2, "P9", "Older line", "New");
  s.site.propose(3, "P2", "Second line", "New", "published-card");
  const before = await s.read();
  await s.runner.tick();
  assert.deepEqual(s.site.results.map((r) => r.body), [
    { status: "conflict", errorCode: "PARAGRAPH_CHANGED" },
    { status: "conflict", errorCode: "PARAGRAPH_MISSING" },
    { status: "rejected", errorCode: "CONTENT_UNAVAILABLE" },
  ]);
  assert.equal(await s.read(), before);
  assert.deepEqual(s.kicks, []);
  assert.equal(s.site.count("/sync"), 1);
});

for (const [name, status] of [["a dropped connection", 0], ["a 503", 503]] as const)
  test(`after ${name} the kept outcome is sent again without touching the manuscript`, async () => {
    const s = await setup();
    s.site.propose(1, "P2", "Second line", SECRET);
    s.site.resultStatus = status;
    await s.runner.tick();
    const file = path.join(s.root, "blog-edits", ID(1) + ".json");
    const kept = await readFile(file, "utf8");
    assert.deepEqual(JSON.parse(kept), {
      status: "applied", resultRevision: fingerprint(await s.read()),
    });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const cancelProposalOnPhone = () => { s.site.queue = []; };
    const editedOnMac = (await s.read()).replace(SECRET, "PC에서 다시 고침");
    await writeFile(s.canon, editedOnMac);
    if (status === 503) cancelProposalOnPhone();
    s.site.resultStatus = 200;
    await s.make().tick();
    assert.equal(await s.read(), editedOnMac);
    assert.deepEqual(s.site.results, [{ id: ID(1), body: JSON.parse(kept) }]);
    assert.deepEqual(await s.ledger(), []);
  });

test("a refused report (404, 409) is dropped", async () => {
  for (const status of [404, 409]) {
    const s = await setup();
    s.site.propose(1, "P2", "Second line", "New");
    s.site.resultStatus = status;
    await s.runner.tick();
    assert.deepEqual(await s.ledger(), []);
  }
});

test("a held lock is not reported and the edit lands once it is free", async (t) => {
  const s = await setup();
  s.site.propose(1, "P2", "Second line", "New");
  await writeFile(s.canon + ".lock", "");
  const timer = t.mock.method(globalThis, "setTimeout", (resume: () => void) => setImmediate(resume));
  try {
    for (let i = 0; i < 4; i++) await s.runner.tick();
  } finally {
    timer.mock.restore();
  }
  assert.equal(s.site.results.length, 0);
  assert.deepEqual(await s.ledger(), []);
  await rm(s.canon + ".lock");
  await s.runner.tick();
  assert.equal(s.site.results[0].body.status, "applied");
});

test("an unexpected failure is retried twice and then reported", async () => {
  const s = await setup();
  s.site.propose(1, "P2", "Second line", "New");
  s.projects[0] = { ...s.projects[0], config: { ...s.projects[0].config, canon: path.join(s.root, "gone.md") } };
  await s.runner.tick();
  await s.runner.tick();
  assert.deepEqual(s.site.results, []);
  await s.runner.tick();
  assert.deepEqual(s.site.results, [
    { id: ID(1), body: { status: "rejected", errorCode: "APPLY_FAILED" } },
  ]);
});

test("a save that lands and then fails is not written twice", async () => {
  const s = await setup();
  s.site.propose(1, "P1", "First line", "First line\n\nAdded");
  const configCheckedOnlyOnReadBack = { ...s.projects[0].config, media: s.root };
  s.projects[0] = { ...s.projects[0], config: configCheckedOnlyOnReadBack };
  await s.runner.tick();
  assert.deepEqual(s.site.results, []);
  const saved = await s.read();
  assert.match(saved, /Added/);
  await s.runner.tick();
  assert.equal(await s.read(), saved);
  assert.deepEqual(s.site.results, [
    { id: ID(1), body: { status: "applied", resultRevision: fingerprint(saved) } },
  ]);
});

test("a proposal with an unusable id never names a file", async () => {
  const s = await setup();
  s.site.queue.push({
    id: "../../outside", contentId: "card", paragraphId: "P2", baseRevision: "0".repeat(64),
    before: "Second line", text: "New", origin: "mobile",
  });
  const before = await s.read();
  await s.runner.tick();
  assert.equal(await s.read(), before);
  assert.deepEqual(await s.ledger(), []);
});

test("editable projects are the unpublished cards with a manuscript; a missing profile throws", async () => {
  const userData = await temp();
  await assert.rejects(readEditableProjects(userData), /PROFILE_MISSING/);
  const cards: object[] = [];
  for (const [id, stage] of [["draft", "editing"], ["done", "published"]]) {
    const dir = path.join(userData, id);
    await mkdir(dir);
    const { canon } = await markupFixture(dir);
    cards.push({
      id, title: id, date: "2026-12-22", stage, nextAction: "", publicURL: "", shared: false,
      resources: [{ role: "document", path: canon, label: "doc" }],
    });
  }
  await writeFile(
    path.join(userData, "dashboard.json"),
    JSON.stringify({ schemaVersion: 1, updatedAt: "2026-12-22T00:00:00.000Z", projects: cards }),
  );
  const projects = await readEditableProjects(userData);
  assert.deepEqual(projects.map((p) => p.id), ["draft"]);
  assert.equal(path.basename(projects[0].config.canon), "article.md");
});
