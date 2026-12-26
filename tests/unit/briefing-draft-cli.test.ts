import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { chmod, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { runCommand } from "../../src/agent/cli/command";
import { briefingDraft, type BriefingDraftContext } from "../../src/agent/cli/offline/briefing-draft";
import { uploadBlocker } from "../../src/backend/briefing/briefing-draft-video";
import { startsWithMoov, type PreviewTools, type VideoProbe } from "../../src/engine/media/preview-video";
import { CliError, exitCodes, failureDocument } from "../../src/agent/cli/outcome";
import { run } from "../../src/agent/cli/run";
import type { CliIO } from "../../src/agent/cli/tool-command";
import {
  draftCopyPart,
  draftEtag,
  draftRevision,
  draftRevisionFromEtag,
  sha256Hex,
} from "../../packages/briefing/model";

const key = "fixture-bridge-key";
const cardId = "content:sample-card";
const box = (type: string, payload = 0) => {
  const bytes = Buffer.alloc(8 + payload, 1);
  bytes.writeUInt32BE(bytes.length, 0);
  bytes.write(type, 4, "latin1");
  return bytes;
};
const mp4 = Buffer.concat([box("ftyp", 16), box("moov", 32), box("mdat", 64)]);
const moovLast = Buffer.concat([box("ftyp", 16), box("mdat", 64), box("moov", 32)]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
const copyText = "캡션 첫 줄\n둘째 줄\n\n#초안";
const fits: VideoProbe = {
  format: "mov,mp4,m4a,3gp,3g2,mj2",
  video: { codec: "h264", pixelFormat: "yuv420p", width: 540, height: 960, rotation: 0, transfer: "bt709" },
  audioCodecs: ["aac"],
};

type Stored = { revision: string; video: Buffer; cover: Buffer | null; copy: Buffer | null; updatedAt: string };
type Seen = { method: string; url: string; headers: IncomingMessage["headers"]; parts?: Record<string, { type: string; name: string | null; text: boolean }> };
const site = {
  server: null as unknown as Server,
  origin: "",
  known: new Set<string>(),
  drafts: new Map<string, Stored>(),
  seen: [] as Seen[],
  /** old: a Worker without drafts. race: another upload lands before the PUT. lost: the PUT answers another revision. */
  mode: "ok" as "ok" | "old" | "race" | "lost" | "corrupt" | "redirect",
};
const json = (value: unknown, status = 200) => ({ status, body: Buffer.from(JSON.stringify(value)), type: "application/json" });

/** The contract's Worker half, small enough to read: the real one is apps/mobile-briefing/lib/drafts.ts. */
async function answer(req: IncomingMessage, body: Buffer) {
  const url = new URL(req.url ?? "/", site.origin);
  const seen: Seen = { method: req.method ?? "", url: url.pathname + url.search, headers: req.headers };
  site.seen.push(seen);
  if (site.mode === "redirect") return { status: 302, body: Buffer.alloc(0), type: "text/html" };
  if (req.headers["x-reels-bridge-key"] !== key || req.headers["oai-sites-authorization"] !== "Bearer " + key)
    return json({ error: "UNAUTHORIZED" }, 401);
  const match = /^\/api\/(bridge\/)?drafts\/([^/]+)(?:\/(video|cover))?$/.exec(url.pathname);
  if (!match || site.mode === "old") return json({ error: "NOT_FOUND" }, 404);
  const id = decodeURIComponent(match[2]);
  if (!site.known.has(id)) return json({ error: "UNKNOWN_CONTENT" }, 404);
  const current = site.drafts.get(id) ?? null;
  if (match[1]) {
    const form = await new Response(new Uint8Array(body), { headers: { "content-type": req.headers["content-type"] ?? "" } }).formData();
    seen.parts = {};
    const part = async (name: string) => {
      const value = form.get(name);
      if (value === null) return null;
      seen.parts![name] = typeof value === "string"
        ? { type: "", name: null, text: true }
        : { type: value.type, name: value.name, text: false };
      return typeof value === "string" ? Buffer.from(value) : Buffer.from(await value.arrayBuffer());
    };
    const video = (await part("video"))!, cover = await part("cover"), copy = await part("copy");
    const revision = await draftRevision({ video, cover, copy });
    if (site.mode === "race") {
      site.drafts.set(id, { revision: "f".repeat(64), video: mp4, cover: null, copy: null, updatedAt: new Date().toISOString() });
      return json({ error: "REVISION_MISMATCH", revision: "f".repeat(64) }, 412);
    }
    if (current?.revision === revision) return json({ contentId: id, revision, unchanged: true });
    const expected = draftRevisionFromEtag(req.headers["if-match"]);
    const creating = req.headers["if-none-match"] === "*" && req.headers["if-match"] === undefined;
    if (!creating && !expected) return json({ error: "PRECONDITION_REQUIRED" }, 428);
    if (creating ? current : expected !== current?.revision) return json({ error: "REVISION_MISMATCH", revision: current?.revision ?? null }, 412);
    site.drafts.set(id, { revision, video, cover, copy, updatedAt: new Date().toISOString() });
    return json({ contentId: id, revision: site.mode === "lost" ? "0".repeat(64) : revision, unchanged: false });
  }
  if (!current) return json({ error: "NOT_FOUND" }, 404);
  const pinned = url.searchParams.get("v");
  if (pinned && pinned !== current.revision) return json({ error: "SOURCE_CHANGED" }, 409);
  if (match[3]) {
    const bytes = match[3] === "video" ? current.video : current.cover;
    if (!bytes) return json({ error: "NOT_FOUND" }, 404);
    return { status: 200, body: site.mode === "corrupt" ? Buffer.concat([bytes.subarray(1), Buffer.from([0])]) : bytes, type: "application/octet-stream" };
  }
  return json({
    contentId: id, revision: current.revision, copy: current.copy ? current.copy.toString("utf8") : null,
    hasCover: !!current.cover, video: { bytes: current.video.length }, updatedAt: current.updatedAt,
  });
}

let folder = "";
let files = { video: "", cover: "", copy: "", document: "", keyFile: "", big: "", gif: "", latin1: "", moovLast: "" };
before(async () => {
  site.server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", async () => {
      try {
        const { status, body, type } = await answer(req, Buffer.concat(chunks));
        res.writeHead(status, { "content-type": type, "content-length": body.length, ...(status === 302 ? { location: "/signin" } : {}) }).end(body);
      } catch (error) {
        res.writeHead(500).end(String(error));
      }
    });
  });
  await new Promise<void>((resolve) => site.server.listen(0, "127.0.0.1", resolve));
  site.origin = "http://127.0.0.1:" + (site.server.address() as AddressInfo).port;
  folder = await mkdtemp(path.join(tmpdir(), "briefing-draft-cli-"));
  const at = (name: string) => path.join(folder, name);
  files = { video: at("draft.mp4"), cover: at("cover.jpg"), copy: at("copy.md"), document: at("notes.md"), keyFile: at("bridge.key"),
    big: at("big.jpg"), gif: at("cover.gif"), latin1: at("latin1.txt"), moovLast: at("moov-last.mp4") };
  await writeFile(files.video, mp4);
  await writeFile(files.cover, jpeg);
  await writeFile(files.copy, copyText);
  await writeFile(files.document, "# notes\n");
  await writeFile(files.keyFile, key + "\n", { mode: 0o600 });
  await writeFile(files.big, Buffer.concat([jpeg, Buffer.alloc(2 * 1024 * 1024)]));
  await writeFile(files.gif, "GIF89a-not-allowed");
  await writeFile(files.latin1, Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  await writeFile(files.moovLast, moovLast);
});
after(async () => {
  await new Promise((resolve) => site.server.close(resolve));
  await rm(folder, { recursive: true, force: true });
});
beforeEach(() => {
  site.known = new Set([cardId]);
  site.drafts.clear();
  site.seen = [];
  site.mode = "ok";
});

const io = (env: NodeJS.ProcessEnv = {}): CliIO => ({
  stdin: () => Readable.from([]),
  stdout() {},
  stderr() {},
  env: { REELS_BRIDGE_URL: site.origin, REELS_BRIDGE_KEY_FILE: files.keyFile, ...env },
  cwd: () => folder,
});
let conversions = 0;
const media = (probe: VideoProbe = fits, calls: unknown[] = []): PreviewTools => ({
  async probe() {
    return probe;
  },
  async transcode(source, target, hdr) {
    calls.push({ source, hdr });
    // Like FFmpeg, never the same bytes twice.
    await writeFile(target, Buffer.concat([mp4, Buffer.from("converted" + String(conversions++ % 10))]));
  },
});
const card = () => ({
  updatedAt: "2026-01-01T00:00:00.000Z",
  project: {
    id: cardId, kind: "content", priority: 3, title: "Sample", date: "2026-01-01", dateBasis: "capture", stage: "review",
    nextAction: "review the draft", publicURL: "", shared: false, localNotes: "note",
    publications: [{ channel: "instagram", status: "planned", url: "" }],
    pitches: [{ id: "kept" }],
    resources: [{ role: "footage", path: "/gone/clip.mov", label: "clip.mov" }],
  },
});
/** The app's two content tools over one in-memory card. */
function app(state = card(), stale = 0) {
  const calls: { name: string; args: any }[] = [];
  const agent: NonNullable<BriefingDraftContext["agent"]> = async (name, args: any) => {
    calls.push({ name, args });
    if (name === "reels_get_content") {
      if (args.projectId !== cardId) throw new Error("CONTENT_NOT_FOUND: 등록한 콘텐츠를 찾지 못했어요.");
      return structuredClone(state);
    }
    if (stale-- > 0) {
      state.updatedAt = "2026-01-02T00:00:00.000Z";
      throw new Error("STALE_DASHBOARD: 다른 변경이 먼저 저장됐어요.");
    }
    assert.equal(args.expectedUpdatedAt, state.updatedAt);
    state.project = { ...state.project, ...args.content };
    state.updatedAt = "2026-01-03T00:00:00.000Z";
    return structuredClone(state);
  };
  return { agent, calls, state };
}
const offline: NonNullable<BriefingDraftContext["agent"]> = async () => {
  throw Object.assign(new Error("앱이 꺼져 있어요."), { code: "APP_OFFLINE" });
};

async function draft(args: string[], context: Partial<BriefingDraftContext> = {}) {
  const scope: { signal: AbortSignal; readOnly?: boolean; inFlight?: any } = { signal: new AbortController().signal };
  try {
    const result = await runCommand(briefingDraft, args, scope, () => ({ io: io(), scope, root: folder, media: media(), agent: offline, cacheDir: path.join(folder, "cache"), ...context }));
    return { data: result.data as any, error: undefined, scope };
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { data: undefined as any, error: failureDocument(error, scope).document.error as any, scope };
  }
}
const putArgs = (...more: string[]) => ["put", "--project-id", cardId, "--video", files.video, ...more];
const puts = () => site.seen.filter(({ method }) => method === "PUT");

test("briefing-draft put uploads the files byte for byte, verifies them and links them to the existing card", async () => {
  const { agent, calls, state } = app();
  const { data, error } = await draft(putArgs("--cover", files.cover, "--copy-file", files.copy, "--document", files.document), { agent });
  assert.equal(error, undefined);
  const revision = await draftRevision({ video: mp4, cover: jpeg, copy: copyText });
  assert.deepEqual(
    { ...data, link: undefined },
    {
      contentId: cardId, revision, unchanged: false, url: site.origin + "/?content=content%3Asample-card",
      video: { bytes: mp4.length, transcoded: false, checked: true, sourceBytes: mp4.length },
      cover: { bytes: jpeg.length, type: "image/jpeg" }, copy: { bytes: Buffer.byteLength(copyText) },
      replaced: null, verified: "manifest", link: undefined,
    },
  );
  const [upload] = puts();
  assert.equal(upload.url, "/api/bridge/drafts/content%3Asample-card");
  assert.equal(upload.headers["if-none-match"], "*");
  assert.equal(upload.headers["if-match"], undefined);
  // Every part is a file: a text field would reach the Worker with CRLF line breaks and another revision.
  assert.deepEqual(upload.parts, {
    video: { type: "video/mp4", name: "draft.mp4", text: false },
    cover: { type: "image/jpeg", name: "cover", text: false },
    copy: { type: draftCopyPart.type, name: draftCopyPart.fileName, text: false },
  });
  const stored = site.drafts.get(cardId)!;
  assert.deepEqual([stored.video, stored.cover, stored.copy?.toString()], [mp4, jpeg, copyText]);

  assert.deepEqual(data.link, {
    state: "linked",
    added: [{ role: "draft", label: "draft.mp4" }, { role: "cover", label: "cover.jpg" }, { role: "document", label: "notes.md" }],
  });
  const upsert = calls.find(({ name }) => name === "reels_upsert_content")!.args;
  assert.equal(upsert.expectedUpdatedAt, "2026-01-01T00:00:00.000Z");
  assert.deepEqual(Object.keys(upsert.content).sort(), ["date", "dateBasis", "id", "localNotes", "nextAction", "publicURL", "resources", "stage", "title"]);
  assert.deepEqual(upsert.content.resources.map((r: any) => r.role), ["footage", "draft", "cover", "document"]);
  assert.deepEqual(upsert.content.resources[0], { role: "footage", path: "/gone/clip.mov", label: "clip.mov" });
  // Fields the upsert does not send stay as the app held them.
  assert.deepEqual([state.project.pitches, state.project.publications.length, state.project.priority, state.project.stage], [[{ id: "kept" }], 1, 3, "review"]);

  const again = await draft(putArgs("--cover", files.cover, "--copy-file", files.copy, "--document", files.document), { agent });
  assert.deepEqual([again.data.unchanged, again.data.revision, again.data.link, again.data.replaced], [true, revision, { state: "already", added: [] }, null]);
  assert.equal(puts().length, 1, "the same files are not uploaded twice");
  assert.equal(calls.filter(({ name }) => name === "reels_upsert_content").length, 1);
});

test("briefing-draft put replaces the active draft with If-Match and reports a lost race as a conflict", async () => {
  const first = await draft(putArgs());
  assert.equal(first.data.link.state, "offline");
  const second = await draft(putArgs("--copy-file", files.copy));
  assert.deepEqual([second.data.unchanged, second.data.replaced], [false, first.data.revision]);
  assert.equal(puts()[1].headers["if-match"], draftEtag(first.data.revision));
  assert.equal(puts()[1].headers["if-none-match"], undefined);

  site.mode = "race";
  const raced = await draft(putArgs("--cover", files.cover));
  assert.deepEqual(
    [raced.error.code, raced.error.exitCode, raced.error.retry, raced.error.writeOutcome, raced.error.next],
    ["REVISION_MISMATCH", exitCodes.conflict, "refresh_first", "not_applied", ["reels briefing-draft status --project-id content:sample-card"]],
  );
});

test("briefing-draft put converts what does not fit, or refuses with --transcode never", async () => {
  const hevc: VideoProbe = { ...fits, video: { ...fits.video!, codec: "hevc", transfer: "arib-std-b67" } };
  const calls: any[] = [];
  const converted = await draft(putArgs(), { media: media(hevc, calls) });
  assert.deepEqual(calls, [{ source: files.video, hdr: true }]);
  assert.deepEqual(converted.data.video, { bytes: mp4.length + 10, transcoded: true, checked: true, sourceBytes: mp4.length });
  assert.match(site.drafts.get(cardId)!.video.subarray(-10).toString(), /^converted\d$/);
  // The same source is converted once: its kept copy gives the same revision, so the second put uploads nothing.
  const repeated = await draft(putArgs(), { media: media(hevc, calls) });
  assert.deepEqual([repeated.data.unchanged, repeated.data.revision, calls.length, puts().length], [true, converted.data.revision, 1, 1]);
  assert.deepEqual((await readdir(path.join(folder, "cache"))).length, 1);
  assert.equal((await stat(path.join(folder, "cache"))).mode & 0o777, 0o700);
  // Another cache (another Mac) converts again and replaces the draft: a new revision, never a silent mismatch.
  const elsewhere = await draft(putArgs(), { media: media(hevc, calls), cacheDir: path.join(folder, "cache-2") });
  assert.deepEqual([elsewhere.data.unchanged, elsewhere.data.replaced, calls.length], [false, converted.data.revision, 2]);

  site.drafts.clear();
  const always: any[] = [];
  assert.equal((await draft(putArgs("--transcode", "always"), { media: media(fits, always) })).data.video.transcoded, true);
  assert.equal(always.length, 0, "always reuses the kept copy of the same source too");

  const refused = await draft(putArgs("--transcode", "never"), { media: media(hevc) });
  assert.deepEqual([refused.error.code, refused.error.exitCode, refused.error.detail], ["UNSUPPORTED_MEDIA", exitCodes.usage, "video"]);
  assert.match(refused.error.message, /hevc/);
  // moov at the end plays only after a full download, so it is converted too.
  const late: any[] = [];
  await draft(["put", "--project-id", cardId, "--video", files.moovLast], { media: media(fits, late) });
  assert.equal(late.length, 1);
  // Only the newest few converted copies stay.
  for (let index = 0; index < 8; index++) {
    const source = path.join(folder, "cut-" + index + ".mp4");
    await writeFile(source, Buffer.concat([moovLast, Buffer.from([index])]));
    await draft(["put", "--project-id", cardId, "--video", source, "--dry-run"], { media: media(fits) });
  }
  assert.equal((await readdir(path.join(folder, "cache"))).filter((name) => name.endsWith(".mp4")).length, 6);

  const missing = await draft(putArgs(), { media: null });
  assert.deepEqual([missing.error.code, missing.error.exitCode, missing.error.writeOutcome], ["MEDIA_TOOLS_MISSING", exitCodes.localIo, "not_applied"]);
  site.drafts.clear();
  const unchecked = await draft(putArgs("--transcode", "never"), { media: null });
  assert.deepEqual(unchecked.data.video, { bytes: mp4.length, transcoded: false, checked: false, sourceBytes: mp4.length });
  const notMp4 = await draft(["put", "--project-id", cardId, "--video", files.cover, "--transcode", "never"], { media: null });
  assert.equal(notMp4.error.code, "UNSUPPORTED_MEDIA");
});

test("briefing-draft put never creates a card and stops before the network on bad input", async () => {
  const { agent } = app();
  const unknown = await draft(["put", "--project-id", "content:missing", "--video", files.video], { agent });
  assert.deepEqual([unknown.error.code, unknown.error.writeOutcome, unknown.error.next], ["UNKNOWN_CONTENT", "not_applied", ["reels list-projects --view summary"]]);
  for (const [args, code, detail] of [
    [putArgs("--cover", files.big), "TOO_LARGE", "cover"],
    [putArgs("--cover", files.gif), "UNSUPPORTED_MEDIA", "cover"],
    [putArgs("--copy-file", files.latin1), "UNSUPPORTED_MEDIA", "copy"],
    [putArgs("--document", path.join(folder, "absent.md")), "FILE_UNREADABLE", undefined],
    [["put", "--project-id", cardId, "--video", path.join(folder, "absent.mp4")], "FILE_UNREADABLE", undefined],
    [putArgs("--transcode", "sometimes"), "USAGE", undefined],
    [["put", "--video", files.video], "USAGE", undefined],
    [["put", "--project-id", cardId], "USAGE", undefined],
    [["remove", "--project-id", cardId], "USAGE", undefined],
  ] as const) {
    const { error } = await draft([...args], { agent });
    assert.deepEqual([error?.code, error?.exitCode, error?.detail], [code, exitCodes.usage, detail], args.join(" "));
  }
  assert.deepEqual(site.seen, [], "nothing reached the site");

  // The app is closed, so the site decides: a card it does not have takes no draft.
  site.known.clear();
  const absent = await draft(putArgs());
  assert.equal(absent.error.code, "UNKNOWN_CONTENT");
  assert.match(absent.error.hint, /next sync/);
  assert.equal(puts().length, 0);
});

test("briefing-draft put keeps a byte order mark in the copy and treats an empty copy file as no copy", async () => {
  const marked = path.join(folder, "bom.md"), empty = path.join(folder, "empty.md");
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("첫 줄\r\n둘째 줄")]);
  await writeFile(marked, bytes);
  await writeFile(empty, "");
  const withMark = await draft(putArgs("--copy-file", marked));
  assert.equal(withMark.error, undefined);
  assert.deepEqual([withMark.data.copy, withMark.data.verified], [{ bytes: bytes.length }, "manifest"]);
  assert.equal(withMark.data.revision, await draftRevision({ video: mp4, copy: bytes }));
  assert.deepEqual(site.drafts.get(cardId)!.copy, bytes);

  const blank = await draft(putArgs("--copy-file", empty));
  assert.equal(blank.error, undefined);
  assert.deepEqual([blank.data.copy, blank.data.unchanged, blank.data.replaced], [null, false, withMark.data.revision]);
  assert.equal(blank.data.revision, await draftRevision({ video: mp4 }));
  assert.deepEqual(Object.keys(puts()[1].parts!), ["video"]);
  assert.equal(site.drafts.get(cardId)!.copy, null);
  // An empty video or cover is still a mistake, not "none".
  assert.equal((await draft(["put", "--project-id", cardId, "--video", empty])).error.code, "FILE_UNREADABLE");
  assert.equal((await draft(putArgs("--cover", empty))).error.code, "FILE_UNREADABLE");
});

test("briefing-draft put --dry-run and --no-link change nothing they should not", async () => {
  const { agent, calls } = app();
  const dry = await draft(putArgs("--cover", files.cover, "--dry-run"), { agent });
  assert.deepEqual([dry.data.dryRun, dry.data.unchanged, dry.scope.readOnly], [true, false, true]);
  assert.deepEqual(dry.data.link, { state: "would_link", added: [{ role: "draft", label: "draft.mp4" }, { role: "cover", label: "cover.jpg" }] });
  assert.equal(dry.data.revision, await draftRevision({ video: mp4, cover: jpeg }));
  assert.equal(puts().length, 0);
  assert.equal(site.drafts.size, 0);
  assert.deepEqual(calls.map(({ name }) => name), ["reels_get_content"]);

  const bare = await draft(putArgs("--no-link"), { agent });
  assert.deepEqual(bare.data.link, { state: "skipped" });
  assert.equal(calls.length, 1, "--no-link does not call the app");
  assert.equal(site.drafts.size, 1);
});

test("briefing-draft put keeps the upload when the card link cannot be made", async () => {
  const stale = app(card(), 1);
  const retried = await draft(putArgs(), { agent: stale.agent });
  assert.equal(retried.data.link.state, "linked");
  assert.deepEqual(stale.calls.map(({ name }) => name), ["reels_get_content", "reels_upsert_content", "reels_get_content", "reels_upsert_content"]);
  assert.equal(stale.calls[3].args.expectedUpdatedAt, "2026-01-02T00:00:00.000Z");

  site.drafts.clear();
  const twice = app(card(), 2);
  const failed = await draft(putArgs(), { agent: twice.agent });
  assert.deepEqual([failed.error, failed.data.unchanged, failed.data.verified], [undefined, false, "manifest"]);
  assert.deepEqual(failed.data.link, { state: "failed", code: "STALE_DASHBOARD", message: "다른 변경이 먼저 저장됐어요." });
  assert.equal(site.drafts.size, 1);
});

test("briefing-draft put tells an old site, a wrong key and a damaged upload apart", async () => {
  site.mode = "old";
  const old = await draft(putArgs());
  assert.deepEqual([old.error.code, old.error.writeOutcome], ["DRAFTS_UNSUPPORTED", "not_applied"]);

  site.mode = "redirect";
  assert.equal((await draft(putArgs())).error.code, "SITE_AUTH");
  site.mode = "ok";
  await writeFile(files.keyFile, "another-key", { mode: 0o600 });
  try {
    assert.equal((await draft(putArgs())).error.code, "SITE_AUTH");
    await chmod(files.keyFile, 0o644);
    const open = await draft(putArgs());
    assert.deepEqual([open.error.code, open.error.exitCode], ["CREDENTIAL_UNAVAILABLE", exitCodes.localIo]);
  } finally {
    await writeFile(files.keyFile, key, { mode: 0o600 });
    await chmod(files.keyFile, 0o600);
  }
  const remote = await draft(putArgs(), { io: io({ REELS_BRIDGE_URL: "http://example.invalid" }) });
  assert.equal(remote.error.code, "CREDENTIAL_UNAVAILABLE");
  assert.equal(puts().length, 1, "only the old site saw an upload");

  site.mode = "lost";
  const lost = await draft(putArgs());
  assert.deepEqual([lost.error.code, lost.error.writeOutcome, lost.error.retry], ["REVISION_UNEXPECTED", "applied", "inspect_first"]);

  site.mode = "ok";
  site.drafts.clear();
  const checked = await draft(putArgs("--cover", files.cover, "--verify-download"));
  assert.equal(checked.data.verified, "download");
  const revision = checked.data.revision;
  assert.deepEqual(site.seen.slice(-2).map(({ url }) => url), [
    "/api/drafts/content%3Asample-card/video?v=" + revision,
    "/api/drafts/content%3Asample-card/cover?v=" + revision,
  ]);
  site.drafts.clear();
  site.mode = "corrupt";
  const damaged = await draft(putArgs("--verify-download"));
  assert.deepEqual([damaged.error.code, damaged.error.writeOutcome], ["VERIFY_FAILED", "applied"]);

  const down = await draft(putArgs(), { io: io({ REELS_BRIDGE_URL: "http://127.0.0.1:9" }) });
  assert.deepEqual([down.error.code, down.error.retry, down.error.writeOutcome], ["SITE_UNREACHABLE", "safe", "not_applied"]);
});

test("briefing-draft status reads the active draft and the command never prints the key", async () => {
  const none = await draft(["status", "--project-id", cardId]);
  assert.deepEqual([none.data, none.scope.readOnly], [{ contentId: cardId, url: site.origin + "/?content=content%3Asample-card", draft: null }, true]);
  await draft(putArgs("--copy-file", files.copy, "--no-link"));
  const { data } = await draft(["status", "--project-id", cardId]);
  assert.deepEqual({ ...data.draft, updatedAt: "" }, {
    revision: await draftRevision({ video: mp4, copy: copyText }), video: { bytes: mp4.length }, hasCover: false,
    copyBytes: Buffer.byteLength(copyText), updatedAt: "",
  });
  assert.equal(await sha256Hex(site.drafts.get(cardId)!.copy!), await sha256Hex(Buffer.from(copyText)));

  assert.deepEqual((await draft(["status", cardId])).data, data, "the id alone is the same call");

  // Through the real router: the built-in is listed, a failure is one JSON document, and no output carries the key.
  let stdout = "", stderr = "";
  const real: CliIO = { ...io({ REELS_USER_DATA: folder, REELS_PREVIEW_FFMPEG: "/nonexistent/ffmpeg" }), stdout: (text) => (stdout += text), stderr: (text) => (stderr += text) };
  assert.equal(await run(["briefing-draft", "status", "--project-id", cardId], real), 0);
  assert.equal(JSON.parse(stdout).data.draft.hasCover, false);
  stdout = "";
  assert.equal(await run(["briefing-draft", ...putArgs("--transcode", "never", "--cover", files.cover)], real), 0);
  const uploaded = JSON.parse(stdout);
  assert.deepEqual([uploaded.ok, uploaded.data.unchanged, uploaded.data.link, uploaded.data.video.checked], [true, false, { state: "offline" }, false]);
  stdout = "";
  assert.equal(await run(["briefing-draft", "put", "--project-id", cardId], real), exitCodes.usage);
  assert.equal(JSON.parse(stdout).error.code, "USAGE");
  stdout = "";
  assert.equal(await run(["tools"], real), 0);
  assert.ok(JSON.parse(stdout).data.builtins.some(({ command }: { command: string }) => command === "reels briefing-draft"));
  stdout = "";
  assert.equal(await run(["briefing-draft", "--help"], real), 0);
  assert.match(JSON.parse(stdout).data.help, /reels briefing-draft put --project-id/);
  assert.ok(!(stdout + stderr).includes(key));
});

test("uploadBlocker and startsWithMoov decide what goes up unconverted", async () => {
  assert.equal(uploadBlocker(fits, mp4.length, true), null);
  const with_ = (video: Partial<NonNullable<VideoProbe["video"]>>, rest: Partial<VideoProbe> = {}) => ({ ...fits, ...rest, video: { ...fits.video!, ...video } });
  assert.equal(uploadBlocker(with_({ width: 960, height: 540 }), 1, true), null);
  // 1080x1920 stored sideways is still a portrait frame over the limit; 960x540 turned is 540x960.
  assert.equal(uploadBlocker(with_({ width: 960, height: 540, rotation: -90 }), 1, true), null);
  assert.match(uploadBlocker(with_({ width: 1080, height: 1920 }), 1, true)!, /larger than 540x960/);
  assert.match(uploadBlocker(with_({ width: 960, height: 544 }), 1, true)!, /larger/);
  assert.match(uploadBlocker(with_({ codec: "hevc" }), 1, true)!, /hevc/);
  assert.match(uploadBlocker(with_({ pixelFormat: "yuv420p10le" }), 1, true)!, /yuv420p10le/);
  assert.equal(uploadBlocker(with_({ pixelFormat: "yuvj420p" }), 1, true), null);
  assert.match(uploadBlocker(with_({ transfer: "smpte2084" }), 1, true)!, /HDR/);
  assert.match(uploadBlocker(with_({}, { audioCodecs: ["pcm_s16le"] }), 1, true)!, /pcm_s16le/);
  assert.equal(uploadBlocker(with_({}, { audioCodecs: [] }), 1, true), null);
  assert.match(uploadBlocker(with_({}, { format: "matroska,webm" }), 1, true)!, /MP4/);
  assert.match(uploadBlocker(fits, 1, false)!, /moov/);
  assert.match(uploadBlocker(fits, 32 * 1024 * 1024 + 1, true)!, /over 32.0 MiB/);
  assert.equal(uploadBlocker(fits, 32 * 1024 * 1024, true), null);
  assert.match(uploadBlocker({ ...fits, video: null }, 1, true)!, /no video/);

  assert.equal(await startsWithMoov(files.video), true);
  assert.equal(await startsWithMoov(files.moovLast), false);
  assert.equal(await startsWithMoov(files.cover), false);
  assert.equal(await startsWithMoov(files.copy), false);
});
