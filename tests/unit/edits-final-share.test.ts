import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import type { PowerMonitor } from "electron";
import { EditsFinalShare } from "../../src/desktop/edits-final-share";
import { EditsShareSession } from "../../src/desktop/edits-share-session";
import type { Project } from "../../src/shared/contracts";
import { countEditsCaption, isEditsCaption } from "../../src/shared/edits-final-share";
import type { EditsNativePort } from "../../src/shared/edits";

const preview = {
  fingerprint: "a".repeat(64), windowKey: "b".repeat(64),
  image: "data:image/png;base64,AAA=", account: "@fixture", caption: "",
};
const confirmed = { state: "confirmed", url: "https://www.instagram.com/p/Fixture1/" };
const storeProject: Project = {
  id: "fixture", title: "Fixture", stage: "editing", date: "", nextAction: "",
  publicURL: "", shared: false, publications: [{ channel: "instagram", status: "planned", url: "" }],
};
class FakeMonitor extends EventEmitter {
  idle = "active";
  getSystemIdleState() { return this.idle; }
}
function session(lockedUse = false) {
  const monitor = new FakeMonitor();
  const value = new EditsShareSession(monitor as unknown as PowerMonitor, lockedUse);
  return { monitor, value };
}

test("locked use keeps the lease alive through a screen lock but not through sleep or a switched-out login", async () => {
  const { monitor, value } = session(true);
  const read = async () => {
    const lease = value.watch();
    try { return JSON.parse(await readFile(lease.file, "utf8")); }
    finally { lease.close(); }
  };
  monitor.emit("lock-screen");
  monitor.idle = "locked";
  assert.equal(value.blocked, false);
  assert.deepEqual((({ observedUnlock, lockedUse }) => ({ observedUnlock, lockedUse }))(await read()),
    { observedUnlock: false, lockedUse: true });
  monitor.emit("suspend");
  assert.ok(value.blocked);
  monitor.emit("resume");
  assert.equal(value.blocked, false);
  monitor.emit("user-did-resign-active");
  assert.ok(value.blocked);
  const strict = session();
  const lease = strict.value.watch();
  try { assert.equal(JSON.parse(await readFile(lease.file, "utf8")).lockedUse, false); }
  finally { lease.close(); }
});

test("unlock belongs to the observed session, including across separate operations", async () => {
  const { monitor, value } = session();
  async function observedUnlock() {
    const lease = value.watch();
    try { return JSON.parse(await readFile(lease.file, "utf8")).observedUnlock; }
    finally { lease.close(); }
  }
  assert.equal(await observedUnlock(), false);
  monitor.emit("user-did-become-active");
  assert.equal(await observedUnlock(), false);
  monitor.emit("unlock-screen");
  assert.equal(await observedUnlock(), true);
  assert.equal(await observedUnlock(), true);

  const lease = value.watch();
  const oldRevision = value.revision;
  monitor.emit("lock-screen");
  assert.ok(value.revision > oldRevision);
  assert.ok(value.blocked);
  await assert.rejects(readFile(lease.file), { code: "ENOENT" });
  monitor.emit("unlock-screen");
  assert.equal(await observedUnlock(), true);

  monitor.emit("suspend");
  monitor.emit("resume");
  assert.equal(await observedUnlock(), false);
  monitor.emit("unlock-screen");
  monitor.emit("user-did-resign-active");
  monitor.emit("user-did-become-active");
  assert.equal(await observedUnlock(), false);

  monitor.emit("unlock-screen");
  monitor.idle = "locked";
  assert.ok(value.blocked);
  monitor.idle = "active";
  assert.equal(await observedUnlock(), false);
  assert.equal(await (async () => {
    const fresh = session().value.watch();
    try { return JSON.parse(await readFile(fresh.file, "utf8")).observedUnlock; }
    finally { fresh.close(); }
  })(), false);
});

async function setup(t: TestContext, native: EditsNativePort, project = () => storeProject) {
  const root = await mkdtemp(path.join(tmpdir(), "reels-share-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const start = () => new EditsFinalShare(root, native, async (id) => id === storeProject.id ? project() : undefined, session().value);
  return { root, start };
}

test("concurrent confirmation reserves both keys before dispatch and records one result", async (t) => {
  let reached!: () => void;
  let finish!: () => void;
  const dispatchStarted = new Promise<void>((resolve) => { reached = resolve; });
  const dispatchFinished = new Promise<void>((resolve) => { finish = resolve; });
  let calls = 0;
  const { root, start } = await setup(t, {
    async invoke(operation) {
      if (operation === "final-share-preview") return preview;
      calls++;
      reached();
      await dispatchFinished;
      return confirmed;
    },
  });
  const service = start();
  const ready = await service.preview("fixture");
  assert.equal(ready.state, "ready");
  const first = service.confirm("fixture", ready.token);
  try {
    await dispatchStarted;
    const keys = await readdir(path.join(root, "edits-final-share"));
    assert.equal(keys.length, 2);
    for (const key of keys) {
      assert.deepEqual(JSON.parse(await readFile(path.join(root, "edits-final-share", key), "utf8")), { state: "pending", windowKey: preview.windowKey });
    }
    assert.deepEqual(await service.confirm("fixture", ready.token), { state: "blocked", reason: "busy" });
  } finally {
    finish();
  }
  assert.deepEqual(await first, confirmed);
  assert.deepEqual(await start().preview("fixture"), confirmed);
  assert.equal(calls, 1);
});

test("changed card or cancelled token requires a fresh preview", async (t) => {
  let project = storeProject;
  const { start } = await setup(t, {
    async invoke(operation) {
      assert.equal(operation, "final-share-preview");
      return preview;
    },
  }, () => project);
  const service = start();
  const ready = await service.preview("fixture");
  assert.equal(ready.state, "ready");
  project = { ...project, title: "Different project title" };
  assert.deepEqual(await service.confirm("fixture", ready.token), { state: "blocked", reason: "changed" });
  const fresh = await service.preview("fixture");
  assert.equal(fresh.state, "ready");
  service.cancel(fresh.token);
  assert.deepEqual(await service.confirm("fixture", fresh.token), { state: "blocked", reason: "changed" });
});

test("caption uses the Edits character counter and rotates approval only after exact readback", async (t) => {
  assert.equal(countEditsCaption("🫶🏻한"), 2);
  assert.ok(isEditsCaption("🫶🏻".repeat(2200)));
  assert.equal(isEditsCaption("🫶🏻".repeat(2201)), false);
  const copy = "  바다🩵\n\n#여행  ";
  const nativeCalls: string[] = [];
  const { start } = await setup(t, {
    async invoke(op, args) {
      nativeCalls.push(op);
      if (op === "final-share-preview") return preview;
      assert.equal(op, "final-share-caption");
      assert.equal(args.fingerprint, preview.fingerprint);
      assert.equal(args.caption, copy);
      return { ...preview, caption: copy, fingerprint: "c".repeat(64) };
    },
  });
  const service = start();
  const old = await service.preview("fixture");
  assert.equal(old.state, "ready");
  const next = await service.applyCaption("fixture", old.token, copy);
  assert.equal(next.state, "ready");
  assert.notEqual(next.token, old.token);
  assert.equal(next.caption, copy);
  assert.deepEqual(await service.confirm("fixture", old.token), { state: "blocked", reason: "changed" });
  assert.deepEqual(nativeCalls, ["final-share-preview", "final-share-caption"]);
});

test("unverified caption, different sharing window or invalid body cannot authorize Share", async (t) => {
  let reply = { ...preview, caption: "다른 값" };
  const { start } = await setup(t, {
    async invoke(op) {
      if (op === "final-share-preview") return preview;
      assert.equal(op, "final-share-caption");
      return reply;
    },
  });
  const service = start();
  for (const [body, reason] of [["원문", "caption"], ["다른 값", "changed"], ["a".repeat(2201), "caption"]]) {
    const old = await service.preview("fixture");
    assert.equal(old.state, "ready");
    assert.deepEqual(await service.applyCaption("fixture", old.token, body), { state: "blocked", reason });
    assert.deepEqual(await service.confirm("fixture", old.token), { state: "blocked", reason: "changed" });
    reply = { ...reply, windowKey: "e".repeat(64) };
  }
});

test("scripted export applies copy to the prepared window and a repeated now reuses its receipt", async t => {
  const { publishInstagram } = await import("../../src/desktop/instagram-publish");
  const { writeFile } = await import("node:fs/promises");
  const root = await mkdtemp(path.join(tmpdir(), "reels-ig-script-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let caption = "";
  let presses = 0;
  let exports = 0;
  const locks: string[] = [];
  const fallbacks: unknown[] = [];
  const local = { exportDirectory: root, lock: async (action: string) => { locks.push(action); } };
  const share = new EditsFinalShare(root, { async invoke(op, args) {
    if (op === "final-share-prepare") {
      assert.equal(args.witness, "visible-clip");
      fallbacks.push(args.coverFallback);
      await writeFile(path.join(root, "new-" + ++exports + ".mp4"), "synthetic export");
      return { windowKey: String(exports).padStart(64, "a"), cover: args.cover ? "file" : "first-frame" };
    }
    if (op === "final-share-caption" || op === "final-share-rehearse") caption = String(args.caption);
    if (op === "final-share-confirm") { presses++; return confirmed; }
    return { ...preview, windowKey: String(exports).padStart(64, "a"), everyone: true, caption };
  } }, async () => storeProject, session().value);
  const input = { projectId: storeProject.id, mode: "now" as const, account: "fixture",
    editsProjectId: "ABCD", caption: "hello\n🎆" };
  const edits = { async request(name: string) {
    if (name === "reels_edits_status") return { installed: true, running: true, trusted: true, screenCaptureAllowed: true };
    assert.equal(name, "reels_edits_clip_list");
    const clips = [{ id: "visible-clip" }];
    return { clips, project: { clips, id: input.editsProjectId } };
  } };
  const rehearse = () => publishInstagram({ ...input, mode: "now", dryRun: true }, share, edits, async () => storeProject, local);
  const first = await rehearse();
  assert.equal(first.state, "prepared");
  assert("previewPath" in first && !("token" in first) && "sharePressed" in first && !first.sharePressed);
  assert.equal((await readFile(first.previewPath)).length, Buffer.from("AAA=", "base64").length);
  assert.equal(await share.previous(storeProject.id), undefined);
  assert.equal(presses, 0);
  assert.equal((await publishInstagram(input, share, edits, async () => storeProject, local)).state, "confirmed");
  assert.deepEqual(await publishInstagram(input, share, edits, async () => storeProject, local), confirmed);
  assert.equal(caption, input.caption);
  assert.equal(presses, 1);
  assert.equal((await rehearse()).state, "prepared");
  assert.deepEqual(await share.previous(storeProject.id), confirmed);
  assert.equal(presses, 1);
  assert.deepEqual(locks, ["acquire", "release", "acquire", "release", "acquire", "release"]);
  // Only rehearsals may fall back to the first frame; publication never does.
  assert.deepEqual(fallbacks, [true, false, true]);
});

test("existing exports are rehearsal-only and cannot identify two projects by the same title", async t => {
  const { instagramPublishInput } = await import("../../src/shared/instagram-publish");
  const { uniqueEditsProjectTitle } = await import("../../src/features/edits-automation");
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdir } = await import("node:fs/promises");
  const id = "12345678-1234-4123-8123-123456789012";
  const input = { projectId: "fixture", editsProjectId: id, account: "fixture", mode: "now", resumeExportPath: "/example/reel.mp4" };
  assert.equal(instagramPublishInput.safeParse(input).success, false);
  assert.equal(instagramPublishInput.safeParse({ ...input, dryRun: true }).success, true);
  const root = await mkdtemp(path.join(tmpdir(), "edits-rehearsal-library-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "Fixture.bsledits");
  await mkdir(dir);
  const db = new DatabaseSync(path.join(dir, "Library.db"));
  try {
    db.exec("CREATE TABLE project_refs (id TEXT, name TEXT)");
    const add = db.prepare("INSERT INTO project_refs VALUES (?, ?)");
    add.run(id, "Fixture");
    assert.equal(await uniqueEditsProjectTitle(id, root), "Fixture");
    add.run("other", "Fixture");
    await assert.rejects(uniqueEditsProjectTitle(id, root), /AMBIGUOUS/);
  } finally { db.close(); }
});
