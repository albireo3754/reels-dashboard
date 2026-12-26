import test from "node:test";
import assert from "node:assert/strict";
import { defaultEditSettings } from "../../src/domain/editing/editor";
import {
  resetCoverAdjust,
  resetCoverCrop,
  validateEditSettings,
} from "../../src/domain/editing/editor-model";
import { patchProject } from "../../src/domain/editing/agent-session";
import { parseRange } from "../../src/backend/editing/reels";
const settings = () => {
  const s = defaultEditSettings(10);
  s.place.name = "서울";
  s.place.description = "산책하기 좋은 길";
  s.cover.hook = "산책하기 좋은\n서울의 골목";
  return s;
};
test("editor separates draft saving, video preview and cover requirements", () => {
  const s = settings();
  s.cover.hook = "";
  assert.doesNotThrow(() => validateEditSettings(s, 10, "video"));
  assert.throws(() => validateEditSettings(s, 10, "export"), /두 줄/);
  assert.doesNotThrow(() =>
    validateEditSettings(defaultEditSettings(10), 10, "draft"),
  );
});
test("caption intervals are half-open, ordered and within source duration", () => {
  const s = settings();
  s.captions.items = [
    { id: "a", start: 0, end: 3, text: "먼저 걸어봤어요." },
    { id: "b", start: 3, end: 5, text: "풍경이 보여요." },
  ];
  assert.doesNotThrow(() => validateEditSettings(s, 10, "export"));
  s.captions.items[1].start = 2;
  assert.throws(() => validateEditSettings(s, 10, "video"), /겹치지/);
  s.captions.items[1].start = 3;
  s.captions.items[1].end = 11;
  assert.throws(() => validateEditSettings(s, 10, "video"));
});
test("editor rejects unsupported templates and non-finite positions without changing templates", () => {
  const s = settings();
  s.place.x = NaN;
  assert.throws(() => validateEditSettings(s, 10, "video"));
  s.place.x = 0.5;
  (s.place as any).material = "shell";
  assert.throws(() => validateEditSettings(s, 10));
  const clean = validateEditSettings(settings(), 10, "export");
  assert.equal(clean.place.useDefaultPosition, true);
  assert.equal(clean.cover.useDefaultPosition, true);
});
test("video streaming ranges support seek, suffix and bounded ends", () => {
  assert.deepEqual(parseRange("bytes=10-20", 100), {
    start: 10,
    end: 20,
    partial: true,
  });
  assert.deepEqual(parseRange("bytes=-8", 100), {
    start: 92,
    end: 99,
    partial: true,
  });
  assert.deepEqual(parseRange("bytes=50-", 100), {
    start: 50,
    end: 99,
    partial: true,
  });
  assert.deepEqual(parseRange("bytes=50-200", 100), {
    start: 50,
    end: 99,
    partial: true,
  });
  for (const value of [
    "bytes=100-",
    "bytes=20-10",
    "bytes=0-1,8-9",
    "bytes=-0",
    "bytes=--",
  ])
    assert.throws(() => parseRange(value, 100));
});

const coverProject = () => ({
  schemaVersion: 1 as const,
  id: "8a31f0a4-1f1e-4cd1-9a4e-5f1f0f2f6a11",
  source: {
    id: "8a31f0a4-1f1e-4cd1-9a4e-5f1f0f2f6a11",
    name: "main.mov",
    duration: 10,
    width: 1080,
    height: 1920,
    hdr: false,
    hasAudio: true,
    videoURL: "reels-media://video/x",
  },
  settings: settings(),
  updatedAt: "2026-11-29T00:00:00.000Z",
});
test("cover crop and background correction stay bounded and removable", () => {
  const s = settings();
  s.cover.adjust = { brightness: 10, contrast: -20, saturation: 50 };
  s.cover.crop = { x: 0.1, y: 0.2, width: 0.8, height: 0.7 };
  s.cover.sourceMode = "separate";
  const clean = validateEditSettings(s, 10, "export");
  assert.deepEqual(clean.cover.adjust, { brightness: 10, contrast: -20, saturation: 50 });
  assert.deepEqual(clean.cover.crop, { x: 0.1, y: 0.2, width: 0.8, height: 0.7 });
  assert.equal(clean.cover.sourceMode, "separate");

  const savedBeforeCoverEditing = validateEditSettings(settings(), 10, "export");
  for (const key of ["adjust", "crop", "sourceMode"])
    assert.equal(key in savedBeforeCoverEditing.cover, false, key);
  assert.equal(resetCoverAdjust(savedBeforeCoverEditing), savedBeforeCoverEditing);
  assert.equal(resetCoverCrop(savedBeforeCoverEditing), savedBeforeCoverEditing);
  const { cover: coverAfterAdjustReset } = resetCoverAdjust(clean);
  assert.equal("adjust" in coverAfterAdjustReset, false);
  assert.equal("crop" in resetCoverCrop(clean).cover, false);
  assert.equal(coverAfterAdjustReset.crop?.width, 0.8);
  assert.equal(coverAfterAdjustReset.template, "rosy-auto");

  s.cover.adjust.brightness = 51;
  assert.throws(() => validateEditSettings(s, 10), /허용 범위/);
  s.cover.adjust.brightness = 10;
  s.cover.adjust.saturation = -101;
  assert.throws(() => validateEditSettings(s, 10), /허용 범위/);
  s.cover.adjust.saturation = 0;
  s.cover.crop = { x: 0.5, y: 0, width: 0.6, height: 1 };
  assert.throws(() => validateEditSettings(s, 10), /프레임 안/);
  s.cover.crop = { x: 0, y: 0, width: 0.05, height: 1 };
  assert.throws(() => validateEditSettings(s, 10));
  s.cover.crop = { x: 0, y: 0, width: Number.NaN, height: 1 };
  assert.throws(() => validateEditSettings(s, 10));
  s.cover.crop = { x: 0, y: 0, width: 1, height: 1 };
  (s.cover as { sourceMode?: string }).sourceMode = "still";
  assert.throws(() => validateEditSettings(s, 10), /표지 원본 설정/);
});

test("the cover time follows the separate original's own length", () => {
  const s = settings();
  s.cover.sourceMode = "separate";
  s.cover.time = 1.5;
  const editingSourceSeconds = 10;
  const validateCover = (coverOriginalSeconds: number | null) =>
    validateEditSettings(s, editingSourceSeconds, "cover", coverOriginalSeconds);
  const stillImageWithoutTimeline = null;
  assert.throws(() => validateCover(1), /편집 숫자/);
  assert.doesNotThrow(() => validateCover(2));
  assert.doesNotThrow(() => validateCover(stillImageWithoutTimeline));
  s.cover.time = -1;
  assert.throws(() => validateCover(stillImageWithoutTimeline));
});

test("MCP cover patches set, preserve and clear crop and correction values", () => {
  const project = coverProject();
  const patched = patchProject(project, project.updatedAt, {
    cover: {
      crop: { x: 0.2, y: 0.1, width: 0.6, height: 0.8 },
      adjust: { brightness: 5, contrast: 0, saturation: -10 },
    },
  });
  assert.deepEqual(patched.settings.cover.crop, { x: 0.2, y: 0.1, width: 0.6, height: 0.8 });
  assert.deepEqual(patched.settings.cover.adjust, { brightness: 5, contrast: 0, saturation: -10 });
  const timeOnlyPatch = patchProject(patched, patched.updatedAt, { cover: { time: 2 } });
  assert.deepEqual(timeOnlyPatch.settings.cover.crop, patched.settings.cover.crop);
  assert.deepEqual(timeOnlyPatch.settings.cover.adjust, patched.settings.cover.adjust);
  const cleared = patchProject(timeOnlyPatch, timeOnlyPatch.updatedAt, {
    cover: { crop: null, adjust: null },
  });
  assert.equal("crop" in cleared.settings.cover, false);
  assert.equal("adjust" in cleared.settings.cover, false);
  const separateWithoutOriginal = patchProject(cleared, cleared.updatedAt, {
    cover: { sourceMode: "separate" },
  });
  assert.equal(separateWithoutOriginal.settings.cover.sourceMode, "separate");
  const withFiveSecondOriginal = {
    ...separateWithoutOriginal,
    coverSource: {
      kind: "video" as const,
      name: "cover.mp4",
      duration: 5,
      width: 1080,
      height: 1920,
      url: "reels-media://video/x/cover",
    },
  };
  assert.throws(
    () => patchProject(withFiveSecondOriginal, withFiveSecondOriginal.updatedAt, { cover: { time: 6 } }),
    /허용 범위/,
  );
  const within = patchProject(withFiveSecondOriginal, withFiveSecondOriginal.updatedAt, { cover: { time: 4 } });
  assert.equal(within.settings.cover.time, 4);
});
