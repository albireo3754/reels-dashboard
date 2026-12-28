import test from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ExecutionLogs } from "../../src/shared/node/execution-logs";
import { LocalStore } from "../../src/backend/storage/local-store";
import { EditorService } from "../../src/backend/editing/reels";
import { patchProject } from "../../src/domain/editing/agent-session";
import { defaultEditSettings } from "../../src/domain/editing/editor";

async function installRequestRecordingEditor(root: string) {
  const runtime = path.join(root, "runtime");
  const requests = path.join(root, "requests");
  await mkdir(runtime, { recursive: true });
  await mkdir(requests, { recursive: true });
  const script = path.join(runtime, "reels-editor");
  await writeFile(
    script,
    `#!/bin/sh
case "$1" in
probe)
  case "$(basename "$2")" in
  main.mov) echo '{"duration":2,"width":1080,"height":1920,"hdr":false,"hasAudio":true}' ;;
  cover.mp4) echo '{"duration":5,"width":1080,"height":1920,"hdr":false,"hasAudio":false}' ;;
  still.png) echo '{"duration":null,"width":800,"height":1200,"hdr":false,"hasAudio":false}' ;;
  *) echo '{"duration":1,"width":720,"height":1280,"hdr":false,"hasAudio":false}' ;;
  esac ;;
cover|preview)
  cp "$2" "${requests}/$(basename "$3" .png).json"
  printf 'PNGDATA' > "$3"
  printf '{"request":true}' > "\${3%.png}.style.json"
  echo '{"outputPath":"'"$3"'","manifestPath":"x"}' ;;
*) exit 2 ;;
esac
`,
  );
  await chmod(script, 0o755);
  const requestsOf = async (name: string) =>
    JSON.parse(await readFile(path.join(requests, `${name}.json`), "utf8"));
  return { runtime, requestsOf };
}

async function fixture() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "cover-source-")));
  const { runtime, requestsOf } = await installRequestRecordingEditor(root);
  const store = new LocalStore(root);
  await store.initialize();
  const main = path.join(root, "main.mov");
  await writeFile(main, "MAIN-SOURCE-BYTES");
  const cover = path.join(root, "cover.mp4");
  await writeFile(cover, "COVER-BYTES");
  const still = path.join(root, "still.png");
  await writeFile(still, "STILL-BYTES");
  const service = () =>
    new EditorService({
      logs: new ExecutionLogs(root),
      root,
      runtime,
      store,
      chooseVideo: async () => null,
      chooseCoverSource: async () => cover,
      chooseOutput: async () => null,
      materialize: async () => {
        throw new Error("unused");
      },
      reveal: () => {},
      dataless: async () => false,
    });
  return { root, main, cover, still, service, requestsOf };
}

test("a separate cover original is attached, reused and removed without touching the video", async () => {
  const { root, main, cover, still, service } = await fixture();
  const editor = service();
  try {
    const imported = await editor.importVideo(main);
    assert.equal(imported.coverSource, undefined);
    assert.equal(imported.settings.cover.sourceMode, undefined);
    const videoBeforeAttaching = await readFile(main, "utf8");

    const attached = await editor.setCoverSource(imported, cover);
    assert.notEqual(attached.updatedAt, imported.updatedAt);
    assert.equal(attached.coverSource?.kind, "video");
    assert.equal(attached.coverSource?.name, "cover.mp4");
    assert.equal(attached.coverSource?.duration, 5);
    assert.equal(attached.coverSource?.url, `reels-media://video/${attached.id}/cover`);
    assert.equal(attached.settings.cover.sourceMode, "separate");
    assert.equal(await readFile(main, "utf8"), videoBeforeAttaching);
    assert.equal(attached.source.name, "main.mov");
    assert.equal(attached.source.duration, 2);

    const storedRecord = JSON.parse(
      await readFile(path.join(root, "editor", attached.id, "project.json"), "utf8"),
    );
    assert.equal(storedRecord.coverSource.path, await realpath(cover));
    assert.equal(storedRecord.project.coverSource.name, "cover.mp4");
    assert.equal(await readFile(cover, "utf8"), "COVER-BYTES");

    const freshService = service();
    const opened = await freshService.load(attached.id);
    assert.equal(opened.coverSource?.kind, "video");
    assert.equal(opened.settings.cover.sourceMode, "separate");
    await freshService.dispose();

    const withCoverTimeInVideo = {
      ...attached,
      settings: { ...attached.settings, cover: { ...attached.settings.cover, time: 3 } },
    };
    const stillAttached = await editor.setCoverSource(withCoverTimeInVideo, still);
    assert.equal(stillAttached.coverSource?.kind, "image");
    assert.equal(stillAttached.coverSource?.duration, null);
    assert.equal(stillAttached.settings.cover.time, 0);

    const cleared = await editor.setCoverSource(stillAttached, null);
    assert.equal(cleared.coverSource, undefined);
    assert.equal(cleared.settings.cover.sourceMode, "video");
    const afterClear = JSON.parse(
      await readFile(path.join(root, "editor", cleared.id, "project.json"), "utf8"),
    );
    assert.equal("coverSource" in afterClear, false);
    assert.equal("coverSource" in afterClear.project, false);
  } finally {
    await editor.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("the cover request carries the separate path, crop and adjustment values", async () => {
  const { root, main, cover, service, requestsOf } = await fixture();
  const editor = service();
  try {
    const attached = await editor.setCoverSource(
      await editor.importVideo(main),
      cover,
    );
    const project = await editor.save({
      ...attached,
      settings: {
        ...attached.settings,
        cover: {
          ...attached.settings.cover,
          time: 1.5,
          hook: "한 줄\n두 줄",
          crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.7 },
          adjust: { brightness: 10, contrast: -5, saturation: 30 },
        },
        place: { ...attached.settings.place, name: "서울" },
      },
    });
    const image = await editor.preview(project, project.settings.cover.time, "cover");
    assert.match(image, /^data:image\/png;base64,/);
    const request = await requestsOf("preview");
    assert.equal(request.coverSourcePath, await realpath(cover));
    assert.equal(request.cover.time, 1.5);
    assert.deepEqual(request.cover.crop, { x: 0.1, y: 0.2, width: 0.8, height: 0.7 });
    assert.deepEqual(request.cover.adjust, { brightness: 10, contrast: -5, saturation: 30 });
    assert.equal("coverBaseline" in request, false);

    const beforeAdjustment = true;
    await editor.preview(project, project.settings.cover.time, "cover", beforeAdjustment);
    const baseline = await requestsOf("preview");
    assert.equal(baseline.coverBaseline, true);
    assert.deepEqual(baseline.cover.crop, request.cover.crop);

    const withoutSeparateOriginal = await editor.setCoverSource(project, null);
    await editor.preview(withoutSeparateOriginal, withoutSeparateOriginal.settings.cover.time, "cover");
    const editingSourceRequest = await requestsOf("preview");
    assert.equal("coverSourcePath" in editingSourceRequest, false);

    const reattached = await editor.setCoverSource(withoutSeparateOriginal, cover);
    assert.deepEqual(reattached.settings.cover.crop, { x: 0.1, y: 0.2, width: 0.8, height: 0.7 });
    assert.deepEqual(reattached.settings.cover.adjust, { brightness: 10, contrast: -5, saturation: 30 });
  } finally {
    await editor.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("stale or missing cover originals are refused instead of silently falling back", async () => {
  const { root, main, cover, service } = await fixture();
  const editor = service();
  try {
    const imported = await editor.importVideo(main);
    const separateModeWithoutOriginal = patchProject(imported, imported.updatedAt, {
      cover: { sourceMode: "separate" },
    });
    await assert.rejects(editor.save(separateModeWithoutOriginal), /별도 원본/);
    const attached = await editor.setCoverSource(
      await editor.save({
        ...imported,
        settings: {
          ...imported.settings,
          place: { ...imported.settings.place, name: "서울" },
          cover: { ...imported.settings.cover, hook: "한 줄\n두 줄" },
        },
      }),
      cover,
    );
    const outputOverCoverOriginal = await realpath(cover);
    await assert.rejects(
      editor.render(attached, outputOverCoverOriginal, "cover"),
      /다른 PNG 출력 경로/,
    );
    const unsupportedFile = path.join(root, "notes.txt");
    await writeFile(unsupportedFile, "text");
    await assert.rejects(editor.setCoverSource(attached, unsupportedFile), /PNG·JPG·WebP/);
    await writeFile(cover, "COVER-BYTES-CHANGED");
    await assert.rejects(editor.save(attached), /표지용 원본 파일이 바뀌었어요/);
    await rm(cover);
    const detachedAfterDeletion = await editor.setCoverSource(attached, null);
    assert.equal(detachedAfterDeletion.coverSource, undefined);
    assert.equal(detachedAfterDeletion.settings.cover.sourceMode, "video");
  } finally {
    await editor.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("reusing settings on a new import keeps it on the new video source", async () => {
  const { root, main, service } = await fixture();
  const editor = service();
  try {
    const first = await editor.importVideo(main);
    const reuse = {
      ...defaultEditSettings(2),
      cover: { ...defaultEditSettings(2).cover, sourceMode: "separate" as const, hook: "한 줄\n두 줄" },
    };
    const second = await editor.importVideo(main, reuse);
    assert.equal(second.settings.cover.sourceMode, "video");
    assert.equal(second.settings.cover.hook, "한 줄\n두 줄");
    assert.notEqual(second.id, first.id);
    assert.equal((await stat(main)).isFile(), true);
  } finally {
    await editor.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test("the cover original streams through its own media route", async () => {
  const { root, main, still, service } = await fixture();
  const editor = service();
  try {
    const attached = await editor.setCoverSource(await editor.importVideo(main), still);
    const response = await editor.media(
      new Request(attached.coverSource!.url, { headers: { Origin: "file://" } }),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/png");
    assert.equal(await response.text(), "STILL-BYTES");
    const editingSource = await editor.media(new Request(attached.source.videoURL));
    assert.equal(editingSource.status, 200);
    assert.equal(await editingSource.text(), "MAIN-SOURCE-BYTES");
  } finally {
    await editor.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
