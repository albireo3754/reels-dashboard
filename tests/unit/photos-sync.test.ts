import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ExecutionLogs } from "../../src/shared/node/execution-logs";
import { LocalStore } from "../../src/backend/storage/local-store";
import { PhotosCatalogStore } from "../../src/backend/photos/photos-catalog";
import { PhotosSync, PhotosSyncRunner } from "../../src/backend/photos/photos-sync";
import { runnersByKind, Scheduler } from "../../src/backend/scheduler/scheduler";
import { ScheduleFileStore, type RunRow } from "../../src/backend/scheduler/scheduler-store";
import { EditorService, type BundleAsset, type MaterializedMedia, type PhotosDayScan, type PhotosScanAsset } from "../../src/backend/editing/reels";
import { photosSyncDates } from "../../src/backend/editing/reels/model/photos-sync";
import { FakeRunner, exampleSchedule } from "../fixtures/scheduler";

const GB = 1_000_000_000;
const video = (n: number, at: string, extra: Partial<PhotosScanAsset> = {}): PhotosScanAsset => ({
  id: `ast_v${n}`, mediaKind: "video", capturedAt: at, publicFilename: `IMG_${n}.MOV`, isScreenshot: false, expectedBytes: 5, ...extra,
});
const photo = (n: number, at: string, extra: Partial<PhotosScanAsset> = {}): PhotosScanAsset => ({
  ...video(n, at), id: `ast_p${n}`, mediaKind: "photo", publicFilename: `IMG_${n}.HEIC`, ...extra,
});
const defer = () => {
  let release!: () => void;
  return { promise: new Promise<void>((r) => (release = r)), release };
};

/** The real editor service, ledger, catalog, dashboard store and report file; only Photos is fake. */
async function setup(t: test.TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "photos-sync-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = path.join(root, "runtime");
  await mkdir(runtime);
  await writeFile(path.join(runtime, "reels-editor"), `#!/bin/sh\necho '{"duration":2,"width":1080,"height":1920,"hdr":false,"hasAudio":true}'\n`);
  await chmod(path.join(runtime, "reels-editor"), 0o755);
  const store = new LocalStore(root);
  await store.initialize();
  const catalog = new PhotosCatalogStore(root);

  const world = {
    now: new Date("2026-12-26T03:00:00Z"), // 12:00 KST
    permission: "authorized",
    days: {} as Record<string, PhotosScanAsset[]>,
    fail: new Map<string, string>(),
    gate: new Map<string, Promise<void>>(),
    onScan: () => {},
    scans: [] as string[],
    copies: [] as string[],
    cardCopies: [] as string[],
  };
  const all = () => Object.values(world.days).flat();
  const sources = path.join(root, "native/editor-sources");
  const put = async (folder: string, asset: PhotosScanAsset): Promise<MaterializedMedia> => {
    const dir = path.join(sources, folder);
    await mkdir(dir, { recursive: true });
    const sourcePath = path.join(dir, asset.publicFilename!);
    await writeFile(sourcePath, "12345");
    return { assetID: asset.id, mediaKind: asset.mediaKind, sourcePath, pairedVideoPath: null, originalFilename: asset.publicFilename };
  };
  /** Like the helper: a finished sync folder is returned instead of copied again. */
  const native = async (id: string, folder: string, log: string[]) => {
    const asset = all().find((a) => a.id === id)!;
    const finished = path.join(sources, `sync-${id}`, asset.publicFilename!);
    if (await stat(finished).then(() => true, () => false))
      return { assetID: id, mediaKind: asset.mediaKind, sourcePath: finished, pairedVideoPath: null, originalFilename: asset.publicFilename };
    log.push(id);
    await world.gate.get(id);
    const failure = world.fail.get(id);
    if (failure) throw new Error(failure);
    return put(folder, asset);
  };
  let cards = 0;
  const editor = new EditorService({
    logs: new ExecutionLogs(root), root, runtime, store,
    chooseVideo: async () => null, chooseOutput: async () => null, reveal: () => {},
    materialize: ({ assetID }) => native(assetID, `card-${++cards}`, world.cardCopies),
    materializeMedia: ({ assetID }) => native(assetID, `card-${++cards}`, world.cardCopies),
    groupAssets: async () => all() as BundleAsset[],
  });
  const make = () =>
    new PhotosSync({
      root, editor,
      excluded: () => catalog.excludedAssetIds(),
      dashboard: () => store.load(),
      now: () => world.now,
      photos: {
        permission: async () => world.permission,
        scan: async (date): Promise<PhotosDayScan> => {
          world.scans.push(date);
          world.onScan();
          const failure = world.fail.get(date);
          if (failure) throw new Error(failure);
          const assets = world.days[date] ?? [];
          return { date, assets, groups: assets.length ? [{ start: assets[0].capturedAt, end: assets.at(-1)!.capturedAt, assetIDs: assets.map((a) => a.id) }] : [] };
        },
        materialize: ({ assetId, reserveBytes }) => {
          assert.equal(reserveBytes, 20 * GB);
          return native(assetId, `sync-${assetId}`, world.copies);
        },
      },
    });
  const sync = make();
  let runs = 0;
  const run = (extra: { since?: string; signal?: AbortSignal; sync?: PhotosSync } = {}) =>
    (extra.sync ?? sync).run({ runId: `r_${++runs}`, trigger: "cron", since: extra.since, signal: extra.signal ?? new AbortController().signal });
  const state = async () => JSON.parse(await readFile(sync.file, "utf8"));
  const card = (id: string) =>
    store.update((d) => ({ ...d, projects: [...d.projects, { id, title: `카드 ${id}`, date: "2026-12-26", stage: "captured", nextAction: "", publicURL: "", shared: false, resources: [] }] }));
  const exclude = async (date: string, ids: string[], all: string[]) => {
    await catalog.recordGroups({ localDate: date, indexRunId: "i", permission: "authorized", level: "coarse", groups: [{ id: "g", level: "coarse", assetIDs: all, warnings: [] }] });
    await catalog.select({ localDate: date, assetIds: ids, state: "excluded" });
  };
  return { root, world, editor, store, catalog, sync, make, run, state, card, exclude, sources };
}

test("copies new material once, skips screenshots and exclusions, and touches no card or edit", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [
    video(1, "2026-12-25T01:00:00Z"), photo(2, "2026-12-25T01:05:00Z"),
    photo(3, "2026-12-25T01:06:00Z", { isScreenshot: true }), photo(4, "2026-12-25T01:07:00Z"),
  ];
  await h.exclude("2026-12-25", ["ast_p4"], ["ast_v1", "ast_p2", "ast_p4"]);
  const first = await h.run();
  assert.equal(first.status, "copied");
  assert.deepEqual(first.copied, { videos: 1, photos: 1, bytes: 10 });
  assert.deepEqual(first.skipped, { known: 0, screenshots: 1, excluded: 1, missingCopy: 0 });
  assert.deepEqual(first.visits, [{
    localDate: "2026-12-25", start: "2026-12-25T01:00:00Z", end: "2026-12-25T01:07:00Z",
    videos: 1, photos: 1, copied: 2, failed: 0, remaining: 0, cards: [],
  }]);
  assert.deepEqual(first.ranges, [{ from: "2026-12-13", to: "2026-12-26" }]);
  assert.deepEqual((await h.store.load()).projects, []);
  await assert.rejects(readdir(path.join(h.root, "editor")), /ENOENT/);

  const second = await h.run();
  assert.equal(second.status, "nothing-new");
  assert.deepEqual(second.copied, { videos: 0, photos: 0, bytes: 0 });
  assert.equal(second.skipped!.known, 2);
  assert.deepEqual(second.visits, []);
  assert.deepEqual(h.world.copies, ["ast_v1", "ast_p2"]);
  assert.deepEqual((await h.sync.view({ limit: 5 })).reports.map((r) => r.status), ["nothing-new", "copied"]);
  assert.equal((await stat(h.sync.file)).mode & 0o777, 0o600);
});

test("a failed asset does not stop the rest and only it is copied next time, even outside the window", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-14"] = [video(1, "2026-12-14T01:00:00Z"), video(2, "2026-12-14T02:00:00Z"), video(3, "2026-12-14T03:00:00Z")];
  h.world.fail.set("ast_v2", "command-failed: /private/path/IMG_2.MOV");
  const first = await h.run();
  assert.equal(first.status, "partial");
  assert.equal(first.copied!.videos, 2);
  assert.deepEqual(first.failures, [{ assetId: "ast_v2", localDate: "2026-12-14", reason: "command-failed" }]);
  assert.deepEqual((await h.state()).retryDates, ["2026-12-14"]);
  h.world.fail.clear();
  h.world.copies.length = 0;
  h.world.now = new Date("2026-12-31T03:00:00Z"); // 12-14 has left the 14 days
  const second = await h.run();
  assert.equal(second.status, "copied");
  assert.deepEqual(h.world.copies, ["ast_v2"]);
  assert.deepEqual((await h.state()).retryDates, []);
});

test("stops when the helper refuses at the 20 GB reserve, reports what is left and continues from there", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-08"] = [1, 2, 3].map((n) => video(n, `2026-12-08T0${n}:00:00Z`));
  h.world.fail.set("ast_v2", "disk-reserve: no space");
  const first = await h.run({ since: "2026-12-08" });
  assert.equal(first.ranges![0].from, "2026-12-08");
  assert.deepEqual([first.status, first.copied!.videos, first.remaining, first.failures], ["disk-limit", 1, 2, []]);
  assert.deepEqual(h.world.copies, ["ast_v1", "ast_v2"], "nothing is tried after the refusal");
  h.world.fail.clear();
  h.world.now = new Date("2027-01-10T03:00:00Z");
  const second = await h.run({ since: "2026-12-08" });
  assert.equal(second.status, "copied");
  assert.deepEqual(second.ranges, [{ from: "2026-12-08", to: "2026-12-08" }, { from: "2026-12-26", to: "2027-01-10" }]);
  assert.equal(second.copied!.videos, 2);
});

test("without permission it says so, reads nothing and keeps the days for later", async (t) => {
  const h = await setup(t);
  h.world.permission = "not-determined";
  h.world.days["2026-12-08"] = [video(1, "2026-12-08T01:00:00Z")];
  const denied = await h.run({ since: "2026-12-08" });
  assert.equal(denied.status, "permission-required");
  assert.equal(denied.copied, undefined, "unknown is not zero");
  assert.deepEqual(h.world.scans, []);
  h.world.now = new Date("2026-12-30T03:00:00Z");
  h.world.permission = "limited";
  assert.equal((await h.run({ since: "2026-12-08" })).status, "copied");
  // Limited access may hide assets, so the same days are read again once access is full.
  h.world.days["2026-12-09"] = [video(2, "2026-12-09T01:00:00Z")];
  h.world.permission = "authorized";
  h.world.now = new Date("2027-01-02T03:00:00Z");
  const full = await h.run({ since: "2026-12-08" });
  assert.equal(full.ranges![0].from, "2026-12-08");
  assert.equal(full.copied!.videos, 1);
  assert.equal((await h.state()).scannedThrough, "2027-01-02");
});

test("which days are read: the window, unread days, and days that still owe something", () => {
  assert.equal(photosSyncDates({ retryDates: [] }, "2026-12-26").length, 14);
  assert.equal(photosSyncDates({ retryDates: [] }, "2026-12-26", "2026-12-08")[0], "2026-12-08");
  assert.equal(photosSyncDates({ retryDates: [] }, "2026-12-26", "2026-12-25").length, 14);
  // Closed for 100 days: every day since the last run, none cut off.
  const gap = photosSyncDates({ scannedThrough: "2026-09-17", retryDates: [] }, "2026-12-26");
  assert.deepEqual([gap[0], gap.length], ["2026-09-17", 101]);
  const retry = photosSyncDates({ scannedThrough: "2026-12-25", retryDates: ["2026-08-01"] }, "2026-12-26");
  assert.deepEqual([retry[0], retry[1], retry.length], ["2026-08-01", "2026-12-13", 15]);
});

test("limited access and failed reads never drop a day that still owes something", async (t) => {
  const h = await setup(t);
  const old = [video(1, "2026-12-08T01:00:00Z")];
  h.world.days["2026-12-08"] = old;
  h.world.fail.set("ast_v1", "command-failed: x");
  await h.run({ since: "2026-12-08" });
  h.world.fail.clear();
  h.world.permission = "limited";
  h.world.days = {}; // hidden by limited access
  h.world.now = new Date("2026-12-27T03:00:00Z");
  assert.equal((await h.run()).status, "nothing-new");
  h.world.permission = "authorized";
  h.world.days["2026-12-08"] = old;
  h.world.now = new Date("2026-12-28T03:00:00Z");
  assert.equal((await h.run()).copied!.videos, 1);
  assert.deepEqual((await h.state()).retryDates, []);

  // The same, with access narrowed after the run had seen it as full.
  const turned = await setup(t);
  turned.world.days["2026-12-08"] = old;
  turned.world.fail.set("ast_v1", "command-failed: x");
  await turned.run({ since: "2026-12-08" });
  turned.world.fail.clear();
  turned.world.days = {};
  turned.world.now = new Date("2026-12-27T03:00:00Z");
  turned.world.onScan = () => (turned.world.permission = "limited");
  const narrowed = await turned.run();
  assert.deepEqual([narrowed.status, narrowed.permission], ["nothing-new", "limited"]);
  turned.world.onScan = () => {};
  turned.world.permission = "authorized";
  turned.world.days["2026-12-08"] = old;
  turned.world.now = new Date("2026-12-28T03:00:00Z");
  assert.equal((await turned.run()).copied!.videos, 1);

  const other = await setup(t);
  other.world.days["2026-12-13"] = [video(1, "2026-12-13T01:00:00Z")];
  for (let d = 13; d <= 26; d++) other.world.fail.set(`2026-12-${d}`, "native-error: busy");
  const unread = await other.run();
  assert.deepEqual([unread.status, unread.unreadDates!.length, unread.ranges, unread.copied], ["failed", 14, undefined, undefined]);
  other.world.fail.clear();
  other.world.now = new Date("2026-12-28T03:00:00Z"); // 12-13 has left the window
  assert.equal((await other.run()).copied!.videos, 1);
});

test("access taken away during the run is what the report names, with the finished copies kept", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z"), video(2, "2026-12-25T02:00:00Z")];
  h.world.fail.set("ast_v2", "photos-permission-required: no");
  const gate = defer();
  h.world.gate.set("ast_v2", gate.promise);
  const running = h.run();
  while (h.world.copies.length < 2) await new Promise((r) => setTimeout(r, 5));
  h.world.permission = "denied";
  gate.release();
  const report = await running;
  assert.deepEqual([report.status, report.permission, report.copied!.videos, report.remaining], ["permission-required", "denied", 1, 1]);
});

test("access taken away while the days are read: the days read so far are named, counts are not", async (t) => {
  const h = await setup(t);
  h.world.fail.set("2026-12-15", "photos-permission-required: no");
  h.world.onScan = () => { if (h.world.scans.length === 3) h.world.permission = "denied"; };
  const report = await h.run();
  assert.deepEqual([report.status, report.permission, report.copied], ["permission-required", "denied", undefined]);
  assert.deepEqual(report.ranges, [{ from: "2026-12-13", to: "2026-12-14" }]);
  assert.equal((await h.state()).retryDates.length, 14);
});

test("a day Photos could not read is reported and read again", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-20"] = [video(1, "2026-12-20T01:00:00Z")];
  h.world.fail.set("2026-12-20", "native-error: busy");
  const first = await h.run();
  assert.equal(first.status, "partial");
  assert.deepEqual(first.unreadDates, ["2026-12-20"]);
  assert.deepEqual((await h.state()).retryDates, ["2026-12-20"]);
});

test("an exclusion list that cannot be read stops the copy, also after the file was set aside", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z")];
  await writeFile(h.catalog.file, "{broken");
  assert.deepEqual([(await h.run()).status, h.world.copies], ["failed", []]);
  await h.catalog.overview(); // the screen moves the unreadable file aside and starts empty
  const report = await h.run();
  assert.deepEqual([report.status, report.reason, h.world.copies], ["failed", "catalog-unreadable", []]);
});

test("something excluded while the sync runs is not copied", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z"), video(2, "2026-12-25T02:00:00Z")];
  const gate = defer();
  h.world.gate.set("ast_v1", gate.promise);
  const running = h.run();
  while (!h.world.copies.length) await new Promise((r) => setTimeout(r, 5));
  await h.exclude("2026-12-25", ["ast_v2"], ["ast_v1", "ast_v2"]);
  gate.release();
  const report = await running;
  assert.deepEqual(h.world.copies, ["ast_v1"]);
  assert.equal(report.skipped!.excluded, 1);
});

for (const change of ["excluded", "stopped", "list damaged"] as const)
  test(`${change} while the copy waits for a card import: nothing is copied`, { timeout: 20_000 }, async (t) => {
    const h = await setup(t);
    h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z"), video(2, "2026-12-25T02:00:00Z")];
    const abort = new AbortController();
    const gate = defer();
    h.world.gate.set("ast_v2", gate.promise);
    // The card import takes the ledger as soon as the sync has read it.
    let importing: Promise<unknown> | undefined;
    const ledger = h.editor.photosLedger.bind(h.editor);
    h.editor.photosLedger = async () => {
      const value = await ledger();
      importing ??= h.editor.fromPhotos({ groupID: "g", indexRunID: "r", assetID: "ast_v2" });
      return value;
    };
    const running = h.run({ signal: abort.signal });
    while (!h.world.cardCopies.length) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 30));
    if (change === "excluded") await h.exclude("2026-12-25", ["ast_v1"], ["ast_v1", "ast_v2"]);
    else if (change === "stopped") abort.abort();
    else await writeFile(h.catalog.file, "{broken");
    gate.release();
    const report = await running;
    await importing;
    assert.deepEqual(h.world.copies, []);
    assert.equal(report.status, { excluded: "nothing-new", stopped: "interrupted", "list damaged": "failed" }[change]);
    if (change === "excluded") assert.deepEqual([report.skipped!.excluded, report.skipped!.known], [1, 1]);
  });

test("a recorded copy the user deleted is counted, not brought back", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z")];
  await h.run();
  await rm(path.join(h.sources, "sync-ast_v1"), { recursive: true });
  const report = await h.run();
  assert.equal(report.status, "nothing-new");
  assert.equal(report.skipped!.missingCopy, 1);
  assert.equal(h.world.copies.length, 1);
});

test("cut off after the file was finished but before it was recorded: no second copy, one report per run", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z")];
  await mkdir(path.join(h.sources, "sync-ast_v1"), { recursive: true });
  await writeFile(path.join(h.sources, "sync-ast_v1", "IMG_1.MOV"), "12345");
  await writeFile(h.sync.file, JSON.stringify({ schemaVersion: 1, retryDates: ["2026-12-25"], reports: [{ runId: "r_dead", trigger: "cron", status: "running", startedAt: "2026-12-25T19:20:00Z" }] }));
  assert.equal((await h.sync.view()).reports[0].status, "interrupted");
  const report = await h.run();
  assert.equal(report.status, "copied");
  assert.deepEqual(h.world.copies, []);
  assert.deepEqual((await h.state()).reports.map((r: { runId: string; status: string }) => [r.runId, r.status]), [["r_1", "copied"], ["r_dead", "interrupted"]]);
});

test("card imports reuse synced copies: bundle and single video, and the report names the card later", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z"), photo(2, "2026-12-25T01:05:00Z"), video(3, "2026-12-25T01:10:00Z")];
  await h.run();
  await h.card("content:visit");
  const bundle = await h.editor.importPhotosBundle({ projectId: "content:visit", groupId: "g", indexRunId: "r", assetIds: ["ast_v1", "ast_p2"] });
  assert.equal(bundle.counts.failed, 0);
  assert.ok(bundle.items.every((item) => item.path!.includes("/sync-ast_")));
  const single = await h.editor.fromPhotos({ groupID: "g", indexRunID: "r", assetID: "ast_v3" });
  assert.deepEqual(h.world.cardCopies, [], "no card import copied anything");
  const ledger = await h.editor.photosLedger();
  assert.equal(ledger.assets.ast_v3.editId, single.id);
  // A second edit of a video that already belongs to a card leaves the record alone.
  const owned = ledger.assets.ast_v1.editId;
  await h.editor.fromPhotos({ groupID: "g", indexRunID: "r", assetID: "ast_v1" });
  assert.equal((await h.editor.photosLedger()).assets.ast_v1.editId, owned);

  h.world.days["2026-12-25"].push(video(4, "2026-12-25T01:20:00Z"));
  const later = await h.run();
  assert.equal(later.copied!.videos, 1);
  assert.ok(later.visits![0].cards.some((c) => c.id === "content:visit" && c.title === "카드 content:visit"));
});

test("a single import of a synced copy still checks the current selection", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z")];
  await h.run();
  h.world.days = {};
  await assert.rejects(h.editor.fromPhotos({ groupID: "g", indexRunID: "r", assetID: "ast_v1" }), /editor-asset-not-in-group/);
  assert.deepEqual((await h.store.load()).projects, []);
});

for (const kind of ["bundle", "single"] as const)
  test(`a ${kind} import during the sync shares the copy being made and does not deadlock`, { timeout: 10_000 }, async (t) => {
    const h = await setup(t);
    h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z")];
    await h.card("content:visit");
    const gate = defer();
    h.world.gate.set("ast_v1", gate.promise);
    const running = h.run();
    while (!h.world.copies.length) await new Promise((r) => setTimeout(r, 5));
    const importing = kind === "bundle"
      ? h.editor.importPhotosBundle({ projectId: "content:visit", groupId: "g", indexRunId: "r" })
      : h.editor.fromPhotos({ groupID: "g", indexRunID: "r", assetID: "ast_v1" });
    await new Promise((r) => setTimeout(r, 30));
    gate.release();
    const [report] = await Promise.all([running, importing]);
    assert.equal(report.status, "copied");
    assert.deepEqual([h.world.copies, h.world.cardCopies], [["ast_v1"], []]);
    assert.ok((await h.editor.photosLedger()).assets.ast_v1.editId, "the edit made by the import stays recorded");
    assert.deepEqual(await readdir(h.sources), ["sync-ast_v1"]);
  });

const daily = () =>
  exampleSchedule({
    id: "photos-sync", action: { kind: "photos-sync", since: "2026-12-08" },
    trigger: { type: "cron", expr: "20 4 * * *", timezone: "Asia/Seoul" },
    misfire: { catchUpWithinMinutes: 1440 }, limits: { timeoutMinutes: 120 },
  });
async function scheduled(t: test.TestContext, h: Awaited<ReturnType<typeof setup>>, schedules = [daily()]) {
  await new ScheduleFileStore(h.root).update(() => ({ schedules, result: undefined }));
  const aside = new FakeRunner();
  const notices: { title: string; body: string }[] = [];
  const settled = async () => {
    for (;;) {
      const report = (await h.sync.view({ limit: 1 })).reports[0];
      if (report?.finishedAt) return report;
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const open = () => {
    const scheduler = new Scheduler({
      root: h.root, now: () => h.world.now, log: () => {}, notify: (n) => notices.push(n),
      runner: runnersByKind({ aside, "photos-sync": new PhotosSyncRunner(h.make(), 50) }),
    });
    t.after(() => scheduler.dispose());
    return scheduler;
  };
  return { open, aside, notices, settled };
}

test("days with the app closed end in exactly one catch-up, however late it opens", async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-20"] = [video(1, "2026-12-20T01:00:00Z")];
  const s = await scheduled(t, h);
  const before = s.open();
  await before.tick();
  await before.dispose();
  h.world.now = new Date("2026-12-29T19:19:00Z"); // 04:19 KST on 12-30, a minute before the next time
  const after = s.open();
  await after.tick();
  await after.tick();
  await after.idle();
  const started = after.db.list({ limit: 50 }).filter((r) => r.started_at);
  assert.deepEqual(started.map((r) => [r.trigger, r.status, r.lock_key]), [["catchup", "ok", "photos"]]);
  assert.equal((await h.sync.view()).reports.length, 1);
  assert.deepEqual(h.world.copies, ["ast_v1"]);
  assert.deepEqual(s.notices, []);
});

test("a missing permission is blocked with a notice and does not pause the schedule", async (t) => {
  const h = await setup(t);
  h.world.permission = "denied";
  const s = await scheduled(t, h);
  const scheduler = s.open();
  await scheduler.tick();
  await scheduler.runNow({ id: "photos-sync" });
  await scheduler.tick();
  await scheduler.idle();
  const [run] = scheduler.db.list({ limit: 1 });
  assert.deepEqual([run.status, run.reason], ["blocked", "permission-required"]);
  assert.deepEqual(s.notices.map((n) => n.body), ["권한 필요"]);
  assert.equal((await scheduler.file.read())[0].enabled, true);
});

test("a photos sync and an aside run do not hold each other up; quitting asks only about aside", { timeout: 20_000 }, async (t) => {
  const h = await setup(t);
  h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z"), video(2, "2026-12-25T02:00:00Z")];
  const gate = defer();
  t.after(gate.release);
  h.world.gate.set("ast_v1", gate.promise);
  const s = await scheduled(t, h, [exampleSchedule(), daily()]);
  const scheduler = s.open();
  await scheduler.runNow({ id: "example-loop" });
  await scheduler.runNow({ id: "photos-sync" });
  await scheduler.tick();
  assert.equal(scheduler.db.byStatus("running").length, 2);
  assert.equal(scheduler.running(), 1);
  while (!h.world.copies.length) await new Promise((r) => setTimeout(r, 5));
  s.aside.handles[0].finish({ status: "ok" });
  await scheduler.dispose(); // the file being written is not waited for past the grace time
  gate.release();
  const report = await s.settled();
  assert.deepEqual(h.world.copies, ["ast_v1"], "nothing new starts after the stop");
  assert.deepEqual([report.status, report.copied!.videos, report.remaining], ["interrupted", 1, 1]);
});

for (const late of [false, true])
  test(`stopped during the last copy, which ends ${late ? "after" : "within"} the grace time: run and report agree`, { timeout: 20_000 }, async (t) => {
    const h = await setup(t);
    h.world.days["2026-12-25"] = [video(1, "2026-12-25T01:00:00Z")];
    const gate = defer();
    t.after(gate.release);
    h.world.gate.set("ast_v1", gate.promise);
    const handle = await new PhotosSyncRunner(h.sync, late ? 20 : 5000).start({ schedule: daily(), run: { run_id: "r_1", trigger: "cron" } as RunRow });
    while (!h.world.copies.length) await new Promise((r) => setTimeout(r, 5));
    const stopping = handle.stop();
    if (!late) gate.release();
    await stopping;
    assert.equal((await handle.done).status, "interrupted");
    gate.release();
    let report = (await h.state()).reports[0];
    while (!report.finishedAt) report = (await h.state()).reports[0];
    assert.deepEqual([report.status, report.copied.videos, report.remaining], ["interrupted", 1, 0]);
  });

test("set-schedule: photos-sync defaults, a fixed kind, and a hand-edited kind closes the waiting run", async (t) => {
  const h = await setup(t);
  const s = await scheduled(t, h, []);
  const scheduler = s.open();
  const { schedule } = await scheduler.setSchedule({ id: "photos-sync", action: { kind: "photos-sync", since: "2026-12-08" } });
  assert.deepEqual(
    [schedule.trigger.expr, schedule.misfire.catchUpWithinMinutes, schedule.limits.timeoutMinutes, schedule.action],
    ["20 4 * * *", 1440, 120, { kind: "photos-sync", since: "2026-12-08" }],
  );
  await assert.rejects(scheduler.setSchedule({ id: "photos-sync", action: { kind: "aside", skill: "example-skill" } }), /SCHEDULE_KIND_FIXED/);
  await assert.rejects(scheduler.setSchedule({ id: "photos-sync", action: { skill: "example-skill" } }), /SCHEDULE_ACTION_FIELD/);
  await assert.rejects(scheduler.setSchedule({ id: "other-loop", action: { skill: "example-skill", since: "2026-12-08" } }), /SCHEDULE_ACTION_FIELD/);
  assert.equal((await scheduler.setSchedule({ id: "photos-sync", enabled: false })).schedule.enabled, false);
  await scheduler.setSchedule({ id: "photos-sync", enabled: true });
  await scheduler.tick();
  scheduler.db.insertManual("photos-sync", h.world.now, new Date(h.world.now.getTime() + 60_000), "aside");
  await scheduler.tick();
  assert.equal(scheduler.db.list({ status: "skipped", limit: 5 })[0].reason, "action-changed");
});

test("an app that must not read Photos never does", async (t) => {
  const h = await setup(t);
  const sync = new PhotosSync({ root: h.root, photos: null, editor: h.editor, excluded: async () => new Set(), dashboard: () => h.store.load() });
  await assert.rejects(h.run({ sync }), /photos-unavailable/);
});
