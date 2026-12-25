// 여러 날짜의 Photos 촬영 목록·선별 상태가 앱 재시작 뒤에도 남고, 다시 색인했을 때
// 현재 Photos 결과(추가·삭제·권한 변경)와 구분되는지 고정한다. 사진 원본은 다루지 않는다.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  beginPhotosDayIndex,
  emptyPhotosCatalog,
  linkPhotosAssetEdits,
  maxCatalogDays,
  parsePhotosCatalog,
  photosCatalogActionCheck,
  photosCatalogOverview,
  photosDayView,
  recordPhotosDay,
  setPhotosReview,
  type PhotosCatalog,
} from "../../src/domain/photos/photos-catalog";

const at = (iso: string) => new Date(iso);
const group = (id: string, ids: string[], localDate = "2026-11-01") => ({
  id,
  level: "fine" as const,
  localDate,
  assetIDs: ids,
  warnings: [],
});

/** 2026-11-01 색인 R1: 두 그룹, 영상 1 + 사진 2. */
const firstIndex = (catalog: PhotosCatalog, now = at("2026-11-01T10:00:00Z")) =>
  recordPhotosDay(catalog, {
    localDate: "2026-11-01",
    indexRunId: "run_1",
    permission: "authorized",
    level: "fine",
    groups: [
      group("group_a", ["asset_v", "asset_p1"]),
      group("group_b", ["asset_p2"]),
    ],
    assets: [
      {
        id: "asset_v",
        mediaKind: "video",
        publicFilename: "IMG_0001.MOV",
        capturedAt: "2026-11-01T02:00:00Z",
        durationSeconds: 120,
      },
      { id: "asset_p1", mediaKind: "photo", publicFilename: "IMG_0002.HEIC" },
      { id: "asset_p2", mediaKind: "photo", publicFilename: "IMG_0003.HEIC" },
    ],
    now,
  });

test("a saved day keeps its groups, review states and edit link across a reload of the file", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const selected = setPhotosReview(first.catalog, {
    localDate: "2026-11-01",
    assetIds: ["asset_v", "asset_p1"],
    state: "included",
    now: at("2026-11-01T10:05:00Z"),
  });
  const excluded = setPhotosReview(selected.catalog, {
    localDate: "2026-11-01",
    assetIds: ["asset_p2"],
    state: "excluded",
    now: at("2026-11-01T10:06:00Z"),
  });
  const linked = linkPhotosAssetEdits(excluded.catalog, {
    links: [
      { assetId: "asset_v", editId: "edit-1" },
      { assetId: "asset_p2", editId: "edit-2" },
      { assetId: "asset_ghost", editId: "edit-3" },
    ],
    now: at("2026-11-01T10:07:00Z"),
  });
  // 저장 파일을 그대로 다시 읽어도 같은 상태여야 한다(앱·도우미 재시작).
  const reloaded = parsePhotosCatalog(JSON.parse(JSON.stringify(linked.catalog)));
  const day = reloaded.days["2026-11-01"];
  assert.equal(day.indexRunId, "run_1");
  assert.equal(day.groups.length, 2);
  assert.deepEqual(day.groups[0].assetIds, ["asset_v", "asset_p1"]);
  assert.equal(day.assets.asset_v.review, "included");
  assert.equal(day.assets.asset_p1.review, "included");
  assert.equal(day.assets.asset_p2.review, "excluded");
  assert.equal(day.assets.asset_v.editId, "edit-1");
  assert.equal(day.assets.asset_p2.editId, "edit-2");
  assert.deepEqual(linked.localDates, ["2026-11-01", "2026-11-01"]);
  assert.equal(day.assets.asset_v.mediaKind, "video");
  assert.equal(day.assets.asset_v.durationSeconds, 120);
});

test("several dates stay side by side and the overview lists them newest first", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const second = recordPhotosDay(first.catalog, {
    localDate: "2026-11-02",
    indexRunId: "run_2",
    permission: "authorized",
    level: "coarse",
    groups: [group("group_c", ["asset_x"], "2026-11-02")],
    now: at("2026-11-02T10:00:00Z"),
  });
  const overview = photosCatalogOverview(second.catalog);
  assert.deepEqual(
    overview.days.map((day) => day.localDate),
    ["2026-11-02", "2026-11-01"],
  );
  assert.equal(overview.days[1].counts.assets, 3);
  assert.equal(overview.days[0].counts.assets, 1);
});

test("re-indexing the same date reports added and deleted assets and keeps review decisions", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const selected = setPhotosReview(first.catalog, {
    localDate: "2026-11-01",
    assetIds: ["asset_p2"],
    state: "included",
    now: at("2026-11-01T10:05:00Z"),
  }).catalog;
  const again = recordPhotosDay(selected, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    permission: "authorized",
    level: "fine",
    groups: [group("group_a", ["asset_v", "asset_new"])],
    now: at("2026-11-01T12:00:00Z"),
  });
  const verification = again.verification;
  assert.ok(verification);
  assert.equal(verification.indexRunChanged, true);
  assert.equal(verification.permissionChanged, false);
  assert.deepEqual(verification.addedAssetIds, ["asset_new"]);
  assert.deepEqual(verification.missingAssetIds.sort(), [
    "asset_p1",
    "asset_p2",
  ]);
  assert.equal(verification.missingReason, "deleted");
  // 사라진 자산도 지우지 않고, 정해 둔 선택은 그대로 남긴다.
  assert.deepEqual(verification.reviewedMissingAssetIds, ["asset_p2"]);
  assert.equal(again.day.assets.asset_p2.review, "included");
  assert.equal(again.day.assets.asset_p2.availability, "missing");
  assert.ok(again.day.assets.asset_p2.missingSince);
  // 새 자산은 미정으로 들어온다.
  assert.equal(again.day.assets.asset_new.review, "undecided");
  assert.equal(again.day.assets.asset_v.availability, "present");
});

test("an asset keeps its review when a later index puts it in another group", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const selected = setPhotosReview(first.catalog, {
    localDate: "2026-11-01",
    assetIds: ["asset_p1"],
    state: "included",
    now: at("2026-11-01T10:05:00Z"),
  }).catalog;
  const regrouped = recordPhotosDay(selected, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    permission: "authorized",
    level: "coarse",
    groups: [group("session_a", ["asset_v", "asset_p1", "asset_p2"])],
    now: at("2026-11-01T12:00:00Z"),
  });
  // 같은 자산 ID는 다른 그룹·다른 실행에서도 같은 자산이다.
  assert.equal(regrouped.day.assets.asset_p1.review, "included");
  assert.equal(regrouped.day.assets.asset_p1.groupId, "session_a");
  assert.equal(regrouped.day.assets.asset_p1.lastSeenRunId, "run_2");
  assert.equal(regrouped.verification?.added, 0);
  assert.equal(regrouped.verification?.missing, 0);
});

test("a limited permission explains missing assets instead of calling them deleted", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const again = recordPhotosDay(first.catalog, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    permission: "limited",
    level: "fine",
    groups: [group("group_a", ["asset_v"])],
    now: at("2026-11-01T12:00:00Z"),
  });
  assert.equal(again.verification?.missingReason, "permission-limited");
  assert.equal(again.verification?.permissionChanged, true);
  assert.equal(again.verification?.missing, 2);
});

test("listing the same index run again keeps the earlier comparison", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const again = recordPhotosDay(first.catalog, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    permission: "authorized",
    level: "fine",
    groups: [group("group_a", ["asset_v", "asset_p1", "asset_p2"])],
    now: at("2026-11-01T12:00:00Z"),
  });
  const coarse = recordPhotosDay(again.catalog, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    permission: "authorized",
    level: "coarse",
    groups: [group("session_a", ["asset_v", "asset_p1", "asset_p2"])],
    now: at("2026-11-01T12:01:00Z"),
  });
  assert.equal(coarse.verification?.indexRunId, "run_2");
  assert.equal(coarse.verification?.added, 0);
  assert.equal(coarse.verification?.missing, 0);
  assert.equal(coarse.day.level, "coarse");
});

test("sync alone leaves the saved list untouched and marks the run as pending", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const pending = beginPhotosDayIndex(first.catalog, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    permission: "authorized",
    now: at("2026-11-01T12:00:00Z"),
  });
  assert.equal(pending.days["2026-11-01"].indexRunId, "run_1");
  assert.equal(pending.pending["2026-11-01"].indexRunId, "run_2");
  // 그룹 목록이 오면 pending 권한을 쓰고 표시를 지운다.
  const listed = recordPhotosDay(pending, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    level: "fine",
    groups: [group("group_a", ["asset_v", "asset_p1", "asset_p2"])],
    now: at("2026-11-01T12:01:00Z"),
  });
  assert.equal(listed.catalog.pending["2026-11-01"], undefined);
  assert.equal(listed.day.permission, "authorized");
});

test("review updates name the assets the saved list does not know", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const result = setPhotosReview(first.catalog, {
    localDate: "2026-11-01",
    assetIds: ["asset_v", "asset_ghost"],
    state: "excluded",
    now: at("2026-11-01T10:05:00Z"),
  });
  assert.deepEqual(result.unknownAssetIds, ["asset_ghost"]);
  assert.equal(result.day.assets.asset_v.review, "excluded");
  assert.throws(
    () =>
      setPhotosReview(first.catalog, {
        localDate: "2026-10-30",
        assetIds: ["asset_v"],
        state: "included",
        now: at("2026-11-01T10:05:00Z"),
      }),
    /PHOTOS_DAY_NOT_SAVED/,
  );
});

test("export and move plans built from a stale or incomplete list are refused", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const selected = setPhotosReview(first.catalog, {
    localDate: "2026-11-01",
    assetIds: ["asset_p1"],
    state: "included",
    now: at("2026-11-01T10:05:00Z"),
  }).catalog;
  const reindexed = recordPhotosDay(selected, {
    localDate: "2026-11-01",
    indexRunId: "run_2",
    permission: "authorized",
    level: "fine",
    groups: [group("group_a", ["asset_v"])],
    now: at("2026-11-01T12:00:00Z"),
  }).catalog;

  // 저장 목록에 없는 그룹은 기존 네이티브 검증만 따른다.
  assert.deepEqual(
    photosCatalogActionCheck(reindexed, {
      indexRunId: "run_other",
      groupId: "group_unknown",
      assetIds: ["asset_other"],
    }),
    { allowed: true },
  );
  const stale = photosCatalogActionCheck(reindexed, {
    indexRunId: "run_1",
    groupId: "group_a",
    assetIds: ["asset_p1"],
  });
  assert.equal(stale.allowed, false);
  assert.equal(stale.allowed === false && stale.code, "STALE_INDEX_RUN");

  const missing = photosCatalogActionCheck(reindexed, {
    indexRunId: "run_2",
    groupId: "group_a",
    assetIds: ["asset_v", "asset_p1"],
  });
  assert.equal(missing.allowed, false);
  assert.equal(missing.allowed === false && missing.code, "MISSING_ASSETS");
  assert.deepEqual(missing.allowed === false && missing.missingAssetIds, [
    "asset_p1",
  ]);

  const current = photosCatalogActionCheck(reindexed, {
    indexRunId: "run_2",
    groupId: "group_a",
    assetIds: ["asset_v"],
  });
  assert.deepEqual(current, { allowed: true, localDate: "2026-11-01" });
});

test("the oldest days are dropped past the limit, and only known fields are kept", () => {
  let catalog = emptyPhotosCatalog();
  const start = Date.parse("2026-01-01T10:00:00Z");
  const dateOf = (index: number) =>
    new Date(start + index * 86_400_000).toISOString().slice(0, 10);
  for (let i = 0; i < maxCatalogDays + 2; i++) {
    const date = dateOf(i);
    catalog = recordPhotosDay(catalog, {
      localDate: date,
      indexRunId: `run_${i}`,
      permission: "authorized",
      level: "fine",
      groups: [group(`group_${i}`, [`asset_${i}`], date)],
      now: new Date(start + i * 86_400_000),
    }).catalog;
  }
  assert.equal(Object.keys(catalog.days).length, maxCatalogDays);
  assert.equal(catalog.days[dateOf(0)], undefined);
  assert.equal(catalog.days[dateOf(1)], undefined);
  assert.ok(catalog.days[dateOf(maxCatalogDays + 1)]);

  const parsed = parsePhotosCatalog({
    ...JSON.parse(JSON.stringify(catalog)),
    extra: "dropped",
  });
  assert.equal("extra" in parsed, false);
  assert.throws(() => parsePhotosCatalog({ schemaVersion: 2 }), /읽지 못했어요/);
});

test("the day view can leave the asset list out and keeps counts for the list screen", () => {
  const first = firstIndex(emptyPhotosCatalog());
  const view = photosDayView(first.day, { includeAssets: false });
  assert.equal(view.counts.assets, 3);
  assert.equal(view.counts.undecided, 3);
  assert.equal(view.assets, undefined);
  assert.equal(view.groups.length, 2);
  const full = photosDayView(first.day, { includeAssets: true });
  assert.deepEqual(
    full.assets?.map((asset) => asset.assetId),
    ["asset_v", "asset_p1", "asset_p2"],
  );
});

test("the store keeps the file private, survives a restart and sets an unreadable file aside", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "photos-catalog-"));
  const { PhotosCatalogStore } = await import(
    "../../src/backend/photos/photos-catalog"
  );
  const at1 = new Date("2026-11-01T10:00:00Z");
  const store = new PhotosCatalogStore(root, () => at1);
  assert.deepEqual(await store.overview(), {
    schemaVersion: 1,
    updatedAt: "1970-01-01T00:00:00.000Z",
    days: [],
  });
  await store.beginIndex({
    localDate: "2026-11-01",
    indexRunId: "run_1",
    permission: "authorized",
  });
  await store.recordGroups({
    localDate: "2026-11-01",
    indexRunId: "run_1",
    level: "fine",
    groups: [
      group("group_a", ["asset_v", "asset_p1"]),
      group("group_b", ["asset_p2"]),
    ],
  });
  await store.enrich({
    localDate: "2026-11-01",
    indexRunId: "run_1",
    assets: [{ id: "asset_v", mediaKind: "video", durationSeconds: 60 }],
  });
  await store.select({
    localDate: "2026-11-01",
    assetIds: ["asset_v"],
    state: "included",
  });
  await store.linkEdits([{ assetId: "asset_v", editId: "edit-9" }]);

  const mode = (await stat(store.file)).mode & 0o777;
  assert.equal(mode, 0o600);

  // 새 인스턴스 = 앱 재시작.
  const restarted = new PhotosCatalogStore(root, () => at1);
  const day = await restarted.day("2026-11-01");
  assert.ok(day);
  assert.equal(day.counts.assets, 3);
  assert.equal(day.assets?.find((asset) => asset.assetId === "asset_v")?.review, "included");
  assert.equal(day.assets?.find((asset) => asset.assetId === "asset_v")?.editId, "edit-9");
  assert.equal(day.assets?.find((asset) => asset.assetId === "asset_v")?.mediaKind, "video");

  await writeFile(store.file, "{ not json");
  const recovered = new PhotosCatalogStore(root, () => at1);
  const overview = await recovered.overview();
  assert.deepEqual(overview.days, []);
  assert.match(overview.warning ?? "", /읽지 못해/);
  const kept = (await readdir(root)).filter((file) =>
    file.startsWith("photos-catalog.unreadable-"),
  );
  assert.equal(kept.length, 1);
  assert.equal(await readFile(path.join(root, kept[0]), "utf8"), "{ not json");
});

test("MCP reads and writes the same saved catalog the desktop library uses", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "photos-catalog-mcp-"));
  const { PhotosCatalogStore } = await import(
    "../../src/backend/photos/photos-catalog"
  );
  const now = new Date("2026-11-01T10:00:00Z");
  const store = new PhotosCatalogStore(root, () => now);
  await store.beginIndex({
    localDate: "2026-11-01",
    indexRunId: "run_1",
    permission: "authorized",
  });
  await store.recordGroups({
    localDate: "2026-11-01",
    indexRunId: "run_1",
    level: "fine",
    groups: [group("group_a", ["asset_v", "asset_p1"])],
  });
  const { createAgentDispatch } = await import(
    "../../src/features/agent-tools"
  );
  const { AgentSession } = await import("../../src/domain/editing/agent-session");
  const dispatch = createAgentDispatch({
    session: new AgentSession(),
    editor: {},
    photos: async () => ({}),
    photosCatalog: {
      overview: () => store.overview(),
      day: (input: { localDate: string; includeAssets?: boolean }) =>
        store.day(input.localDate, { includeAssets: input.includeAssets }),
      select: (input: {
        localDate: string;
        assetIds: string[];
        state: "undecided" | "included" | "excluded";
      }) => store.select(input),
      verify: () => store.day("2026-11-01", { includeAssets: false }).then((day) => day!),
    },
  } as never);

  const listed = (await dispatch("reels_photos_catalog", {})) as {
    days: Array<{ localDate: string; counts: { assets: number } }>;
  };
  assert.equal(listed.days.length, 1);
  assert.equal(listed.days[0].counts.assets, 2);

  await dispatch("reels_photos_catalog_select", {
    localDate: "2026-11-01",
    assetIds: ["asset_v"],
    state: "included",
  });
  const day = (await dispatch("reels_photos_catalog", {
    localDate: "2026-11-01",
    includeAssets: true,
  })) as {
    counts: { included: number; undecided: number };
    assets: Array<{ assetId: string; review: string }>;
  };
  assert.equal(day.counts.included, 1);
  assert.equal(day.counts.undecided, 1);
  assert.equal(
    day.assets.find((asset) => asset.assetId === "asset_v")?.review,
    "included",
  );
  const verify = (await dispatch("reels_photos_catalog_verify", {
    localDate: "2026-11-01",
  })) as { localDate: string };
  assert.equal(verify.localDate, "2026-11-01");
});
