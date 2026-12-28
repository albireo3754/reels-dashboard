import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import path from "node:path";
import { runInThisContext } from "node:vm";
import { build } from "esbuild";
import { startDemoMain } from "../fixtures/desktop-main";
import { channels, events, ipcName } from "../../src/middleware/ipc/channels";
import { DEVELOPMENT_MODE_ARGUMENT } from "../../src/domain/workbench/development-mode";

let main: Awaited<ReturnType<typeof startDemoMain>>;
before(async () => { main = await startDemoMain(); });
after(() => main.stop());

const assets = Array.from({ length: 15 }, (_, i) => `demo-asset-${i + 1}`);
const names = (groups: Partial<typeof channels>) =>
  Object.values(groups).flatMap((group) => Object.values(group).map(ipcName)).sort();
async function reindexAndIncludeEveryPhoto() {
  const { indexRunID } = await main.invoke("request", "sync", { date: "2026-08-13" });
  await main.invoke("request", "groups.list", { level: "fine" });
  const decision = {
    schemaVersion: 1, indexRunID, groupID: "demo-group-1", includedAssetIDs: assets, excludedAssetIDs: [],
    label: "합성 하루", confidence: 1, unknowns: [],
  };
  return main.invoke("saveDocument", "decision", decision) as Promise<string>;
}

test("only the main frame of the dashboard window may call a channel", async () => {
  await assert.rejects(main.invokeFromSubframe("loadDashboard"), /Untrusted IPC sender/);
  assert.deepEqual((await main.invoke("loadDashboard")).projects, []);
});

test("demo mode answers every channel but those of a real account or app", () => {
  const { muse, editsFinalShare, episodeTranscription, callShorts, meetingNotes, workbench, ...answered } = channels;
  assert.deepEqual(main.channels(), names(answered));
});

test("the preload uses every name of the table and no other", async () => {
  const { outputFiles } = await build({
    entryPoints: ["src/desktop/preload.ts"], bundle: true, write: false, platform: "node", format: "cjs",
    external: ["electron"], define: { "process.platform": '"darwin"' },
  });
  const invoked = new Set<string>(), subscribed = new Set<string>();
  const ipcRenderer = {
    invoke: async (name: string) => { invoked.add(name); return {}; },
    on: (name: string) => { subscribed.add(name); },
    removeListener() {},
  };
  const callAll = (value: object): void => {
    for (const member of Object.values(value))
      if (typeof member === "function") void member(() => {}, () => {});
      else if (member && typeof member === "object") callAll(member);
  };
  const contextBridge = { exposeInMainWorld: (_name: string, bridge: object) => callAll(bridge) };
  const load = runInThisContext(`(function (require, process) {${outputFiles[0]!.text}\n})`);
  load(() => ({ contextBridge, ipcRenderer }), { argv: [DEVELOPMENT_MODE_ARGUMENT] });
  assert.deepEqual([...invoked].sort(), names(channels));
  assert.deepEqual([...subscribed].sort(), Object.values(events).sort());
});

test("indexing Photos fills the saved list, and the channels read it back", async () => {
  await reindexAndIncludeEveryPhoto();
  const overview = await main.invoke("photosCatalog:overview");
  assert.deepEqual(overview.days.map((day: any) => [day.localDate, day.counts.assets]), [["2026-08-13", 15]]);
  assert.deepEqual((await main.invoke("photosCatalog:day", { localDate: "2026-08-13" })).groups[0].assetIds, assets);
  assert.equal((await main.invoke("photosCatalog:verify", { localDate: "2026-08-13" })).localDate, "2026-08-13");
  await assert.rejects(main.invoke("photosCatalog:day", { localDate: "yesterday" }));
});

test("a Photos request reads only a file and a folder that this session chose", async () => {
  const decision = await reindexAndIncludeEveryPhoto();
  await assert.rejects(main.invoke("request", "groups.delete", {}), /Unsupported command/);
  await assert.rejects(main.invoke("request", "export.apply", { plan: "/etc/hosts" }), /File access was not granted/);
  await assert.rejects(main.invoke("request", "export.plan", { decision, to: "/demo/iCloud/Exports" }), /Choose a destination directory first/);
  await assert.rejects(main.invoke("imageURL", "/etc/hosts"), /Image access was not granted/);
  const to = await main.invoke("chooseDestination");
  assert.deepEqual((await main.invoke("request", "export.plan", { decision, to })).plan.includedAssetIDs, assets);
  await reindexAndIncludeEveryPhoto();
  await assert.rejects(main.invoke("request", "export.plan", { decision, to }), /PHOTOS_CATALOG_STALE/);
});

test("moving originals asks first, and cancelling is the default", async () => {
  const decision = await reindexAndIncludeEveryPhoto(), to = await main.invoke("chooseDestination");
  const envelope = await main.invoke("request", "move.plan", { decision, to });
  const plan = await main.invoke("saveDocument", "move-plan", envelope.plan);
  const apply = () => main.invoke("request", "move.apply", { plan, digest: envelope.digest });
  const asked: any[] = [];
  const answer = (response: number) => {
    main.dialog.showMessageBox = async (parent, options) => {
      asked.push([parent === main.window, options.defaultId, options.cancelId, options.buttons]);
      return { response };
    };
  };
  answer(0);
  await assert.rejects(apply(), /이동을 취소했어요/);
  answer(1);
  assert.ok(await apply());
  assert.deepEqual(asked, Array(2).fill([true, 0, 0, ["취소", "검증 후 원본 이동"]]));
});

test("an opened document is granted, and a cancelled dialog returns null", async () => {
  assert.equal(await main.invoke("openDocument"), null);
  assert.equal(await main.invoke("exportSnapshot"), null);
  const file = await main.invoke("saveDocument", "decision", { a: 1 });
  assert.equal(path.dirname(file).startsWith(main.folder), true);
  main.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  assert.deepEqual(await main.invoke("openDocument"), { path: file, data: { a: 1 } });
});

test("saving the dashboard needs the revision that was read, and tells the window", async () => {
  await assert.rejects(main.invoke("saveDashboard", {}), /현재 현황을 다시 조회해주세요/);
  const { updatedAt, ...value } = await main.invoke("loadDashboard");
  main.sent.length = 0;
  await main.invoke("saveDashboard", { ...value, updatedAt }, updatedAt);
  assert.deepEqual(main.sent, ["dashboard:changed"]);
});

test("demo mode answers without a credential and refuses what it cannot make", async () => {
  assert.equal((await main.invoke("youtube:connect")).connection, null);
  assert.equal((await main.invoke("instagram:get")).connection, null);
  await assert.rejects(main.invoke("contentMedia:gif", "a", "b.mov"), /UNSUPPORTED: 데모 화면에서는 GIF를/);
  await assert.rejects(main.invoke("contentMedia:slowmo", "a", "b.mov"), /UNSUPPORTED: 데모 화면에서는 슬로우 영상을/);
  await assert.rejects(main.invoke("mobileBriefing:open"), /브리핑 사이트 연결 정보를 확인해주세요/);
});

test("demo mode saves no API key, and an embedded frame cannot send one", async () => {
  const input = { provider: "openai", value: "sk-proj-" + "a".repeat(40) };
  assert.deepEqual(await main.invoke("apiCredits:keys"), []);
  await assert.rejects(main.invoke("apiCredits:saveKey", input), /UNSUPPORTED/);
  await assert.rejects(main.invoke("apiCredits:removeKey", "openai"), /UNSUPPORTED/);
  await assert.rejects(main.invokeFromSubframe("apiCredits:saveKey", input), /Untrusted IPC sender/);
  await assert.rejects(stat(path.join(main.profile, "api-keys.json")), /ENOENT/);
});
