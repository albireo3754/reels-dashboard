import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { FakeRunner, exampleSchedule } from "../fixtures/scheduler";
import { run } from "../../src/agent/cli/run";
import { createAgentDispatch, type AgentPorts } from "../../src/agent/tools";
import { AnalysisSelection } from "../../src/backend/analysis/analysis-selection";
import { BlogComments } from "../../src/backend/blog/blog-comments";
import { ContentLibrary } from "../../src/backend/content";
import { EditorService } from "../../src/backend/editing/reels";
import { InstagramInsightsStore } from "../../src/backend/insights/instagram-insights-store";
import { YoutubeMetricsStore } from "../../src/backend/insights/youtube-metrics-store";
import { PhotosCatalogStore } from "../../src/backend/photos/photos-catalog";
import { ClipUpload } from "../../src/backend/publishing/clip-upload";
import { ICloudDelivery } from "../../src/backend/publishing/icloud-delivery";
import { ICloudDownload } from "../../src/backend/publishing/icloud-download";
import { Scheduler } from "../../src/backend/scheduler/scheduler";
import { LocalStore } from "../../src/backend/storage/local-store";
import { closeProfileStores, storeFileOf, UnifiedStore } from "../../src/backend/storage/unified-store";
import { transcribeAudio } from "../../src/backend/transcription/audio-transcript";
import { InputFormService } from "../../src/backend/workflow/input-form-service";
import { AgentSession } from "../../src/domain/editing/agent-session";
import type { TranscribeAudioInput } from "../../src/domain/transcription/transcription";
import { GifConverter } from "../../src/engine/gif";
import { SlowmoService, type SlowmoRunner } from "../../src/engine/slowmo";
import { startAgentSocket } from "../../src/middleware/agent/agent-socket";

// A write the app refused before it changed anything has to say so. An agent told "unknown" instead stops, or
// repeats a write it was told never to repeat. Each call below goes through the real socket, dispatch and service on
// a temporary profile, and the bytes on disk are compared: "not_applied" is only true when they are the same.

type Json = Record<string, any>;

async function reels(root: string, tool: string, input: Json) {
  let stdout = "";
  const code = await run([tool, "--input", "-"], {
    stdin: () => Readable.from([JSON.stringify(input)]),
    stdout: (text) => (stdout += text),
    stderr: () => {},
    env: { REELS_USER_DATA: root },
    cwd: () => root,
  });
  const { error, data } = JSON.parse(stdout);
  assert.equal(code, error?.exitCode ?? 0, stdout);
  return { code, error, data } as { code: number; error: Json; data: any };
}

/** The content of every file below `root`, without the socket record and the read-side files of SQLite. */
async function bytes(root: string, at = root): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(at, { withFileTypes: true })) {
    const file = path.join(at, entry.name);
    if (entry.isDirectory()) Object.assign(files, entry.name === "agent" ? {} : await bytes(root, file));
    else if (!/-(wal|shm)$/.test(entry.name))
      files[path.relative(root, file)] = createHash("sha256").update(await readFile(file)).digest("hex");
  }
  return files;
}

const card = (id: string, resources: Json[] = [], more: Json = {}) => ({
  id, title: id, date: "2026-11-02", dateBasis: "capture", localNotes: "", stage: "captured", nextAction: "",
  publicURL: "", resources, ...more,
});
const pitch = {
  id: "d1", channel: "instagram", title: "Sample", hookFamily: "list", coverHooks: ["one / two"], source: "ten clips",
  effort: "S", readiness: "ready", updatedAt: "2026-11-02T00:00:00Z",
};
const day = "2026-01-15";

/** A profile with one of each record, and the app side of the socket over the real services. */
async function openApp(t: TestContext, { unified = false } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-refusals-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  if (unified) {
    UnifiedStore.open(storeFileOf(root), { create: true }).close();
    t.after(closeProfileStores);
  }
  const at = (name: string) => path.join(root, name);
  const drive = at("drive"), cloud = at("cloud");
  await Promise.all([drive, cloud, at("media")].map((folder) => mkdir(folder)));
  const video = at("media/clip.mov"), cover = at("media/cover.png"), taken = at("media/taken.mov"), takenGif = at("media/taken.gif");
  for (const file of [video, cover, taken, takenGif, at("media/one.mov"), at("drive/a.mov")]) await writeFile(file, "synthetic " + file);

  const store = new LocalStore(root);
  await store.initialize();
  const edit = { kind: "video" as const, id: randomUUID(), title: "Edit" };
  const content = new ContentLibrary(store, undefined, async () => [edit]);
  const add = async (value: Json) => content.upsert(value as never, (await store.load()).updatedAt);
  await add(card("content:a", [{ role: "footage", path: video, label: "clip" }]));
  await add(card("content:b", [], { publications: [{ channel: "blog", status: "published", url: "https://example.com/b", publishedAt: "2026-11-02" }] }));
  await add(card("content:c", [], { publications: [{ channel: "blog", status: "published", url: "https://example.com/c", publishedAt: "2026-11-02" }] }));
  await add(card("content:old"));
  await content.merge({ targetId: "content:a", sourceIds: ["content:old"], expectedUpdatedAt: (await store.load()).updatedAt });
  await content.setPitches({ projectId: "content:a", pitches: [pitch] as never, expectedUpdatedAt: (await store.load()).updatedAt });

  const comments = new BlogComments(store);
  const comment = await comments.create({ postUrl: "https://m.blog.naver.com/demo_blog/123" });

  const scheduler = new Scheduler({ root, runner: new FakeRunner() });
  t.after(() => scheduler.dispose());
  await scheduler.file.update(() => ({ schedules: [exampleSchedule()], result: undefined }));

  const catalog = new PhotosCatalogStore(root);
  await catalog.recordGroups({ localDate: day, indexRunId: "run-1", permission: "authorized", level: "coarse", groups: [{ id: "g", level: "coarse", assetIDs: ["p1"], warnings: [] }] });

  // Probes answer; an encoder that starts would be a call that got past its checks.
  const probe: SlowmoRunner = (command) => {
    assert.equal(command, "probe");
    return { done: Promise.resolve({ width: 1080, height: 1920, duration: 120, fps: 30, hdr: false, hasAudio: false }), cancel() {} };
  };
  const slowmo = new SlowmoService("unused", undefined, probe);
  const gif = new GifConverter("unused", undefined, async (executable) => {
    assert.match(executable, /ffprobe$/);
    return { stdout: JSON.stringify({ streams: [{ width: 1080, height: 1920, avg_frame_rate: "30/1" }], format: { duration: "120" } }), stderr: "" };
  });

  const status = { directory: false, package: false, ubiquitous: true, dataless: false, downloading: false, requested: false, currency: "current" as const };
  const downloads = new ICloudDownload({
    root: drive, home: root, userData: root,
    provider: {
      inspect: async (file) => ({ ...status, directory: (await stat(file)).isDirectory() }),
      request: async () => assert.fail("nothing may be requested"),
      volume: async () => ({ volume: "v", local: true, ubiquitous: false, availableBytes: 0 }),
    },
  });
  t.after(() => downloads.dispose());

  const selection = new AnalysisSelection(store, { search: async () => ({ matches: [], revision: 0 }) as never });
  const formDb = new DatabaseSync(":memory:");
  t.after(() => formDb.close());
  const forms = new InputFormService(formDb);
  const form = { version: 1, title: "Sample", introduction: "", facts: [], questions: [{ id: "q1", section: "s", prompt: "Which?", required: true, images: [] }] };
  const formId = randomUUID();
  await forms.create({ formId, workspace: root, form });
  await forms.save({ formId, expectedRevision: 0, answers: [{ questionId: "q1", status: "answered", text: "first" }] });

  const dispatch = createAgentDispatch({
    session: new AgentSession(),
    dashboard: () => store.load(),
    content,
    editor: new EditorService({ root, runtime: root, store } as never),
    blogComments: comments,
    scheduler: { set: (v: unknown) => scheduler.setSchedule(v), runNow: (v: unknown) => scheduler.runNow(v) },
    photosCatalog: { select: (v: any) => catalog.select(v) },
    slowmo, gif, downloads,
    icloud: new ICloudDelivery(content, cloud, async () => assert.fail("no native call"), at("history")),
    clipUpload: new ClipUpload(content, async () => assert.fail("no cover"), root),
    instagramInsights: new InstagramInsightsStore(root, async () => assert.fail("no network")),
    youtubeMetrics: new YoutubeMetricsStore(root, async () => assert.fail("no network")),
    analysisSelection: selection,
    transcription: { transcribeAudio: (input: TranscribeAudioInput) => transcribeAudio({ transcribe: async () => assert.fail("no paid call") }, input) },
    forms: { request: async (action: string, input: Json) => (action === "form-create" ? forms.create(input) : forms.save(input)) },
  } as unknown as AgentPorts);
  t.after(await startAgentSocket(root, dispatch));
  return { root, at, store, comment, edit, video, cover, taken, takenGif, formId, form, revision: async () => (await store.load()).updatedAt };
}
type App = Awaited<ReturnType<typeof openApp>>;

const invalid = { exitCode: 2, retry: "fix_input" };
const notFound = { exitCode: 4, retry: "fix_input" };
const unavailable = { exitCode: 4, retry: "no" };
const listProjects = ["reels list-projects --view summary"];

/** Runs each call and checks its answer, that it says nothing was applied, and that this is true. */
async function refused(app: App, calls: [tool: string, input: Json, code: string, kind: { exitCode: number; retry: string }, next?: string[]][]) {
  const before = await bytes(app.root);
  for (const [tool, input, code, kind, next] of calls) {
    const { error } = await reels(app.root, tool, input);
    const at = `${tool} ${code}: ${JSON.stringify(error)}`;    assert.ok(error, `${tool} was refused`);
    assert.partialDeepStrictEqual(error, { code, writeOutcome: "not_applied", ...kind }, at);
    if (next) assert.deepEqual(error.next, next, at);
    assert.deepEqual(await bytes(app.root), before, at);
  }
}

async function contentRefusals(app: App) {
  const expectedUpdatedAt = await app.revision();
  const missing = { projectId: "content:none", expectedUpdatedAt };
  const merged = { projectId: "content:old", expectedUpdatedAt };
  const planned = { channel: "blog", status: "planned" };
  const content = (resources: Json[], id = "content:a") => ({ content: card(id, resources), expectedUpdatedAt });
  const merge = (targetId: string, ...sourceIds: string[]) => ({ targetId, sourceIds, expectedUpdatedAt });
  await refused(app, [
    ["set-publication", { ...missing, ...planned }, "CONTENT_NOT_FOUND", notFound, listProjects],
    ["set-publication", { ...merged, ...planned }, "PROJECT_MERGED", notFound, listProjects],
    ["set-pitches", { ...missing, pitches: [] }, "CONTENT_NOT_FOUND", notFound, listProjects],
    ["set-source-board", { ...missing, board: null }, "CONTENT_NOT_FOUND", notFound, listProjects],
    ["decide-pitch", { projectId: "content:a", expectedUpdatedAt, pitchId: "d9", decision: "picked" }, "PITCH_NOT_FOUND", notFound, ["reels get-content --project-id content:a"]],
    ["link-project-edit", { ...missing, edit: { kind: "video", id: app.edit.id } }, "CONTENT_NOT_FOUND", notFound, listProjects],
    ["link-project-edit", { projectId: "content:a", expectedUpdatedAt, edit: { kind: "video", id: randomUUID() } }, "EDIT_NOT_FOUND", notFound, ["reels list-project-edits"]],
    ["upsert-content", content([], "content:old"), "PROJECT_MERGED", notFound, listProjects],
    ["upsert-content", content([{ role: "footage", path: app.at("media/none.mov"), label: "x" }]), "INVALID_RESOURCE", invalid],
    ["upsert-content", content([{ role: "footage", path: app.at("media"), label: "x" }]), "INVALID_RESOURCE", invalid],
    ["upsert-content", content([1, 2].map((label) => ({ role: "footage", path: app.video, label: String(label) }))), "DUPLICATE_RESOURCE", invalid],
    ["merge-projects", merge("content:a", "content:none"), "INVALID_PROJECT_MERGE", invalid],
    ["merge-projects", merge("content:b", "content:c"), "PROJECT_PUBLICATION_CONFLICT", unavailable],
  ]);
}

test("a refused card write says it was not applied, and the store holds the same bytes", async (t) =>
  contentRefusals(await openApp(t)));
test("the unified store refuses the same card writes the same way", async (t) =>
  contentRefusals(await openApp(t, { unified: true })));

test("a refused comment, schedule, photo choice or form save leaves its store as it was", async (t) => {
  const app = await openApp(t);
  const stamp = "2026-11-02T00:00:00.000Z";
  await refused(app, [
    ["create-blog-comment", { postUrl: "https://example.com/1" }, "INVALID_POST_URL", invalid],
    ["create-blog-comment", { postUrl: "https://blog.naver.com/demo_blog/123" }, "DUPLICATE", invalid],
    ["update-blog-comment", { id: randomUUID(), expectedUpdatedAt: stamp, note: "x" }, "NOT_FOUND", notFound, ["reels list-blog-comments"]],
    ["remove-blog-comment", { id: randomUUID(), expectedUpdatedAt: stamp }, "NOT_FOUND", notFound, ["reels list-blog-comments"]],
    ["run-schedule-now", { id: "none" }, "SCHEDULE_NOT_FOUND", notFound, ["reels get-schedules"]],
    ["set-schedule", { id: "new" }, "SCHEDULE_INCOMPLETE", invalid],
    ["set-schedule", { id: "example-loop", action: { kind: "photos-sync" } }, "SCHEDULE_KIND_FIXED", invalid],
    ["set-schedule", { id: "example-loop", action: { since: "2026-11-02" } }, "SCHEDULE_ACTION_FIELD", invalid],
    ["photos-catalog-select", { localDate: "2020-01-01", assetIds: ["p1"], state: "included" }, "PHOTOS_DAY_NOT_SAVED", notFound, ["reels photos-catalog"]],
    ["update-analysis-selection", { projectId: "content:a", expectedRevision: 0, candidate: { sampleId: "none", usable: true, reason: "x" } }, "CANDIDATE_NOT_FOUND", notFound, ["reels get-analysis-selection --project-id content:a"]],
    ["update-analysis-selection", { projectId: "content:a", expectedRevision: 0, representative: { groupId: "g", sampleId: "s", reason: "x" } }, "GROUP_MEMBER_REQUIRED", invalid],
    ["form-create", { formId: app.formId, workspace: app.root, form: { ...app.form, title: "Other" } }, "FORM_ID_CONFLICT", invalid],
    ["form-save", { formId: app.formId, expectedRevision: 1, fillMissing: true, answers: [{ questionId: "q1", status: "answered", text: "other" }] }, "ANSWER_CONFLICT", invalid],
    ["form-save", { formId: app.formId, expectedRevision: 1, fillMissing: true, submit: true, answers: [] }, "VOICE_DRAFT_ONLY", invalid],
    ["set-instagram-topics", { topics: {} }, "INSTAGRAM_NOT_CONNECTED", unavailable],
    ["refresh-youtube-metrics", {}, "YOUTUBE_NOT_CONNECTED", unavailable],
  ]);
});

test("an output that is there, or a range outside the clip, is an input to change whatever tool refused it", async (t) => {
  const app = await openApp(t);
  const { video: sourcePath, at } = app;
  await refused(app, [
    ["start-slowmo", { sourcePath, outputPath: app.taken }, "SLOWMO_OUTPUT_EXISTS", invalid],
    ["start-slowmo", { sourcePath, outputPath: at("none/new.mov") }, "SLOWMO_OUTPUT", invalid],
    ["start-slowmo", { sourcePath: at("none.mov"), outputPath: at("media/new.mov") }, "SLOWMO_SOURCE", invalid],
    ["start-slowmo", { sourcePath, outputPath: at("media/new.mov"), start: 500 }, "SLOWMO_RANGE", invalid],
    ["cancel-slowmo", { jobId: "none" }, "SLOWMO_JOB", notFound, ["reels get-app-state"]],
    ["convert-gif", { sourcePath, outputPath: app.takenGif }, "GIF_OUTPUT_EXISTS", invalid],
    ["convert-gif", { sourcePath, outputPath: at("none/new.gif") }, "GIF_OUTPUT", invalid],
    ["convert-gif", { sourcePath: at("none.mov"), outputPath: at("media/new.gif") }, "GIF_SOURCE", invalid],
    ["convert-gif", { sourcePath, outputPath: at("media/new.gif"), start: 500 }, "GIF_RANGE", invalid],
    ["convert-gif", { sourcePath, outputPath: at("media/new.gif"), end: 5, crop: { x: 0, y: 0, width: 0.01, height: 0.01 } }, "GIF_CROP", invalid],
    ["transcribe-audio", { filePath: sourcePath, outputPath: app.taken }, "OUTPUT_EXISTS", invalid],
    ["cancel-render", { jobId: randomUUID() }, "RENDER_JOB_NOT_FOUND", notFound, ["reels status"]],
    ["import-video", { sourcePath: at("none.mov") }, "VIDEO_SOURCE", invalid],
    ["update-project", { projectId: app.edit.id, expectedUpdatedAt: "2026-11-02T00:00:00.000Z", patch: { cover: { time: 1 } } }, "EDITOR_PROJECT_NOT_FOUND", notFound, listProjects],
  ]);
});

test("a delivery, an upload copy or a download that cannot start leaves nothing behind", async (t) => {
  const app = await openApp(t);
  const expectedUpdatedAt = await app.revision();
  const projectId = "content:a";
  const files = [{ sourcePath: app.video, name: "clip.mov", role: "final" }];
  const file = app.at("drive/a.mov");
  await refused(app, [
    ["set-project-outbound", { projectId, expectedUpdatedAt, directory: app.at("elsewhere") }, "ICLOUD_DESTINATION", invalid],
    ["set-project-outbound", { projectId: "content:none", expectedUpdatedAt, directory: app.at("cloud/x") }, "CONTENT_NOT_FOUND", notFound, listProjects],
    ["start-icloud-delivery", { projectId, expectedUpdatedAt, files }, "OUTBOUND_NOT_CONFIGURED", unavailable],
    ["create-clip-upload-bundle", { projectId, expectedUpdatedAt, description: "x" }, "UPLOAD_SELECTION", invalid],
    ["create-clip-upload-bundle", { projectId, expectedUpdatedAt, description: "x", videoPath: app.taken }, "UPLOAD_SOURCE", invalid],
    ["start-icloud-download", { paths: [app.video] }, "OUTSIDE_ICLOUD", invalid],
    ["start-icloud-download", { paths: [file, file] }, "OVERLAPPING_PATHS", invalid],
    ["start-icloud-download", { paths: [file], localCopy: {} }, "INSUFFICIENT_SPACE", unavailable],
    ["start-icloud-download", { paths: [file], localCopy: { directory: app.at("drive/copy") } }, "COPY_LOCATION", invalid],
    ["cancel-icloud-download", { jobId: randomUUID() }, "JOB_NOT_FOUND", notFound, ["reels get-app-state"]],
    ["cleanup-icloud-download-copy", { copyId: randomUUID() }, "COPY_NOT_FOUND", notFound, ["reels get-app-state"]],
  ]);
});

/** An app that answers every call with one error. */
async function failing(t: TestContext, message: string, code?: string) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-refusals-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  t.after(await startAgentSocket(root, async () => { throw Object.assign(new Error(message), code ? { code } : {}); }));
  return root;
}
const publication = { projectId: "content:a", expectedUpdatedAt: "2026-11-02T00:00:00.000Z", channel: "blog", status: "planned" };

test("an error nobody classified stays unknown and names the read that shows the state", async (t) => {
  for (const [message, code] of [["코드 없는 앱 오류", "TOOL_ERROR"], ["NEVER_SEEN: x", "NEVER_SEEN"]] as const) {
    const root = await failing(t, message);
    const { error } = await reels(root, "set-publication", publication);
    assert.partialDeepStrictEqual(error, {
      code, exitCode: 4, retry: "inspect_first", writeOutcome: "unknown", next: ["reels get-content --project-id content:a"],
    });
    assert.match(error.hint, /does not say/);
    // Four writes leave nothing to read; the declared hint says where to look.
    const gif = await reels(root, "convert-gif", { sourcePath: "/abs/in.mov", outputPath: "/abs/out.gif" });
    assert.equal(gif.error.next, undefined);
    assert.match(gif.error.hint, /outputPath/);
    const read = await reels(root, "get-content", { projectId: "content:a" });
    assert.partialDeepStrictEqual(read.error, { code, exitCode: 4, retry: "no", writeOutcome: "none" });
    assert.equal(read.error.next, undefined);
  }
});

test("the Photos helper's lower-case stale code is a stale revision", async (t) => {
  const input = { groupId: "g", indexRunId: "r", assetId: "a" };
  // From the helper the code has its own field; from the app it leads the message.
  for (const code of [undefined, "stale-index-run"]) {
    const { error } = await reels(await failing(t, "stale-index-run: 다시 색인해주세요.", code), "import-photos-video", input);
    assert.partialDeepStrictEqual(error, {
      code: "stale-index-run", message: "다시 색인해주세요.", exitCode: 5, retry: "refresh_first", writeOutcome: "not_applied",
      next: ["reels photos-groups --level coarse"],
    });
  }
  // Other words before a colon are text, not a code.
  const { error } = await reels(await failing(t, "ffmpeg-error: x"), "import-photos-video", input);
  assert.partialDeepStrictEqual(error, { code: "TOOL_ERROR", message: "ffmpeg-error: x" });
});

test("the app names the field it refused on one line", async () => {
  const dispatch = createAgentDispatch({} as AgentPorts);
  await assert.rejects(dispatch("reels_set_publication", { ...publication, channel: "none", status: 1 }), (error: Error & { code?: string }) => {
    assert.equal(error.code, "INVALID_INPUT");
    assert.match(error.message, /^INVALID_INPUT: channel: .+ \(1 more\)$/);
    assert.doesNotMatch(error.message, /\n/);
    return true;
  });
});
