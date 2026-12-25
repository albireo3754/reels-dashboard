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
import { EditorService } from "../../src/features/reel-editing";
import { patchProject } from "../../src/domain/editing/agent-session";
import { defaultEditSettings } from "../../src/domain/editing/editor";

// A stand-in `reels-editor`: probe reports fixed metadata per file name, and the
// cover route saves the request it received so tests can read what was asked for.
async function fakeRuntime(root: string) {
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
  const { runtime, requestsOf } = await fakeRuntime(root);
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
    const mainBytes = await readFile(main, "utf8");

    const attached = await editor.setCoverSource(imported, cover);
    // Attaching is a record change, so the revision moves like a settings save.
    assert.notEqual(attached.updatedAt, imported.updatedAt);
    assert.equal(attached.coverSource?.kind, "video");
    assert.equal(attached.coverSource?.name, "cover.mp4");
    assert.equal(attached.coverSource?.duration, 5);
    assert.equal(attached.coverSource?.url, `reels-media://video/${attached.id}/cover`);
    assert.equal(attached.settings.cover.sourceMode, "separate");
    // The editing source file is untouched and still the project's source.
    assert.equal(await readFile(main, "utf8"), mainBytes);
    assert.equal(attached.source.name, "main.mov");
    assert.equal(attached.source.duration, 2);

    // The record keeps the path; a fresh service reads the same public shape.
    const record = JSON.parse(
      await readFile(path.join(root, "editor", attached.id, "project.json"), "utf8"),
    );
    assert.equal(record.coverSource.path, await realpath(cover));
    assert.equal(record.project.coverSource.name, "cover.mp4");
    assert.equal(await readFile(cover, "utf8"), "COVER-BYTES");

    const reloaded = service();
    const opened = await reloaded.load(attached.id);
    assert.equal(opened.coverSource?.kind, "video");
    assert.equal(opened.settings.cover.sourceMode, "separate");
    await reloaded.dispose();

    // A still image replaces it and resets the cover time to 0.
    const stillAttached = await editor.setCoverSource(
      { ...attached, settings: { ...attached.settings, cover: { ...attached.settings.cover, time: 3 } } },
      still,
    );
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

    // The before/after preview asks the same engine for the unadjusted background.
    await editor.preview(project, project.settings.cover.time, "cover", true);
    const baseline = await requestsOf("preview");
    assert.equal(baseline.coverBaseline, true);
    assert.deepEqual(baseline.cover.crop, request.cover.crop);

    // Without a separate original the request stays on the editing source.
    const plain = await editor.setCoverSource(project, null);
    await editor.preview(plain, plain.settings.cover.time, "cover");
    const single = await requestsOf("preview");
    assert.equal("coverSourcePath" in single, false);

    // Saved values survive a reload (crop/adjust are stored by revision).
    const values = await editor.setCoverSource(plain, cover);
    assert.deepEqual(values.settings.cover.crop, { x: 0.1, y: 0.2, width: 0.8, height: 0.7 });
    assert.deepEqual(values.settings.cover.adjust, { brightness: 10, contrast: -5, saturation: 30 });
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
    // Separate mode without an attached original cannot be saved.
    await assert.rejects(
      editor.save(
        patchProject(imported, imported.updatedAt, {
          cover: { sourceMode: "separate" },
        }),
      ),
      /별도 원본/,
    );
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
    // The cover PNG may not be written over either original.
    await assert.rejects(
      editor.render(attached, await realpath(cover), "cover"),
      /다른 PNG 출력 경로/,
    );
    // Unsupported files never become a cover original.
    const text = path.join(root, "notes.txt");
    await writeFile(text, "text");
    await assert.rejects(editor.setCoverSource(attached, text), /PNG·JPG·WebP/);
    // An edited cover original is reported, not quietly used.
    await writeFile(cover, "COVER-BYTES-CHANGED");
    await assert.rejects(editor.save(attached), /표지용 원본 파일이 바뀌었어요/);
    // A deleted original must not trap the project: detaching it still works.
    await rm(cover);
    const detached = await editor.setCoverSource(attached, null);
    assert.equal(detached.coverSource, undefined);
    assert.equal(detached.settings.cover.sourceMode, "video");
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
    // The editing source route still serves the video
    const video = await editor.media(new Request(attached.source.videoURL));
    assert.equal(video.status, 200);
    assert.equal(await video.text(), "MAIN-SOURCE-BYTES");
  } finally {
    await editor.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
