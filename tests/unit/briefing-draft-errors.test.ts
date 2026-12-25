import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { briefingDraftCommand, briefingDraftUsage } from "../../src/agent/cli/offline/briefing-draft";
import { draftRevision } from "../../packages/briefing/model";
import { CliError, failureDocument } from "../../src/agent/cli/outcome";

// What a caller of `reels briefing-draft` sees when the work itself fails: every field of the error, in the
// order it is printed. `trail` is what an interruption would report at each request to the site.
type Context = Parameters<typeof briefingDraftCommand>[1];
type Scope = Parameters<typeof briefingDraftCommand>[2];

const cardId = "content:sample card";
const origin = "https://briefing.example";
const box = (type: string, payload = 0) => {
  const bytes = Buffer.alloc(8 + payload, 1);
  bytes.writeUInt32BE(bytes.length, 0);
  bytes.write(type, 4, "latin1");
  return bytes;
};
const mp4 = Buffer.concat([box("ftyp", 16), box("moov", 32), box("mdat", 64)]);
const probed = { format: "mov,mp4", video: { codec: "h264", pixelFormat: "yuv420p", width: 540, height: 960, rotation: 0, transfer: "bt709" }, audioCodecs: ["aac"] };
const hevc = { ...probed, video: { ...probed.video, codec: "hevc" } };
type Media = NonNullable<Context["media"]>;
const media = (extra: Partial<Media> = {}): Media => ({ probe: async () => probed, transcode: async (_source, target) => writeFile(target, mp4), ...extra });

let folder = "";
const at = (name: string) => path.join(folder, name);
before(async () => {
  folder = await realpath(await mkdtemp(path.join(tmpdir(), "briefing-draft-errors-")));
  await writeFile(at("draft.mp4"), mp4);
  await writeFile(at("not-video.mp4"), "plain text, not a video");
  await writeFile(at("empty"), "");
  await writeFile(at("cover.gif"), "GIF89a-not-allowed");
  await writeFile(at("big.jpg"), Buffer.alloc(2 * 1024 * 1024 + 1, 1));
  await writeFile(at("big.md"), Buffer.alloc(64 * 1024 + 1, 97));
  await writeFile(at("latin1.md"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  await writeFile(at("locked.md"), "locked", { mode: 0o000 });
  await writeFile(at("key"), "synthetic-key", { mode: 0o600 });
  await writeFile(at("open-key"), "synthetic-key");
  await chmod(at("open-key"), 0o644);
  await writeFile(at("empty-key"), "", { mode: 0o600 });
  await writeFile(at("broken-helper"), "#!/bin/sh\necho account-name\nexit 1\n", { mode: 0o755 });
});
after(() => rm(folder, { recursive: true, force: true }));

const inspect = {
  next: ["reels briefing-draft status --project-id 'content:sample card'"],
  hint: "Repeating the same put is safe: the same files answer unchanged true.",
};
const states: Record<string, string> = {
  null: "nothing pending",
  [JSON.stringify({ retry: "inspect_first", writeOutcome: "unknown", ...inspect })]: "unknown",
  [JSON.stringify({ retry: "inspect_first", writeOutcome: "applied", ...inspect })]: "stored",
};

const credentialHint = "The bridge's site address and key come from the Keychain (the com.rosy.reels-mobile-bridge LaunchAgent names the account). Tests set REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE (0600). Never pass a key as an argument.";
const unknownCardHint = "A card made a moment ago reaches the site with the next sync (about a minute, with the app and the bridge running). Capture groups (capture:...) take no draft.";

type Answer = { status: number; body?: unknown } | Error;
const revisionOf = async (init: RequestInit) => {
  const form = init.body as FormData;
  const bytes = async (name: string) => (form.has(name) ? new Uint8Array(await (form.get(name) as Blob).arrayBuffer()) : null);
  return draftRevision({ video: (await bytes("video"))!, cover: await bytes("cover"), copy: await bytes("copy") });
};
const notFound: Answer = { status: 404, body: { error: "NOT_FOUND" } };
/** Answers the site's requests in order. "stored" is what a working site answers. */
type Step = Answer | "stored" | "damaged";

async function draft(args: string[], steps: Step[] = [], context: Partial<Context> = {}, env: NodeJS.ProcessEnv = {}) {
  const scope: Scope = { signal: new AbortController().signal };
  const trail: unknown[] = [];
  let revision = await draftRevision({ video: mp4 });
  const answer = async (init: RequestInit): Promise<{ status: number; body?: unknown }> => {
    const step = steps.shift();
    assert.ok(step, "the site was asked more often than expected");
    if (step instanceof Error) throw step;
    if (typeof step === "object") return step;
    if (init.method === "PUT") revision = await revisionOf(init);
    else if (step === "damaged") return { status: 200, body: { contentId: cardId, revision, copy: null, hasCover: true, video: { bytes: 1 }, updatedAt: "2026-01-01T00:00:00.000Z" } };
    return { status: 200, body: { contentId: cardId, revision, unchanged: false, copy: null, hasCover: false, video: { bytes: mp4.length }, updatedAt: "2026-01-01T00:00:00.000Z" } };
  };
  const fetcher: typeof fetch = async (_url, init = {}) => {
    trail.push(scope.inFlight ?? null);
    const { status, body } = await answer(init);
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  };
  const io: Context["io"] = { stdin: () => Readable.from([]), stdout() {}, stderr() {}, env, cwd: () => folder, script: at("nowhere/reels.mjs") };
  const run = briefingDraftCommand(args, {
    io, root: folder, media: media(), cacheDir: at("cache"), fetch: fetcher,
    credential: async () => ({ url: origin, token: "synthetic-key" }),
    agent: async () => { throw Object.assign(new Error("closed"), { code: "APP_OFFLINE" }); },
    ...context,
  }, scope);
  const result = await run.then(
    ({ data }) => ({ data }),
    (error: unknown) => {
      if (!(error instanceof CliError)) throw error;
      return { error: failureDocument(error, scope).document.error };
    },
  );
  assert.equal(steps.length, 0, "the site was asked less often than expected");
  return {
    text: JSON.stringify(result).replaceAll(folder, "<folder>"),
    trail: [...trail, scope.inFlight ?? null].map((state) => states[JSON.stringify(state)] ?? JSON.stringify(state)),
  };
}
const put = (...more: string[]) => ["put", "--project-id", cardId, "--video", at("draft.mp4"), ...more];
const video = (name: string, ...more: string[]) => ["put", "--project-id", cardId, "--video", at(name), ...more];
const app = (code: string, message = code + ": 앱 오류"): Partial<Context> => ({ agent: async () => { throw new Error(message); } });
const real: Partial<Context> = { credential: undefined };
const stored = (step: Step, ...rest: Step[]): Step[] => [notFound, "stored", step, ...rest];

type Case = [name: string, run: () => ReturnType<typeof draft>, expected: unknown, trail: string[]];
const cases: Case[] = [
  ["video missing", () => draft(video("absent.mp4")),
    { error: { code: "FILE_UNREADABLE", message: "--video: ENOENT: no such file or directory, stat '<folder>/absent.mp4'", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage } },
    ["nothing pending"]],
  ["video is a folder", () => draft(video(".")),
    { error: { code: "FILE_UNREADABLE", message: "--video is not a readable file: <folder>", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage } },
    ["nothing pending"]],
  ["video empty", () => draft(video("empty")),
    { error: { code: "FILE_UNREADABLE", message: "--video is not a readable file: <folder>/empty", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage } },
    ["nothing pending"]],
  ["video not an MP4", () => draft(video("not-video.mp4", "--transcode", "never"), [], { media: null }),
    { error: { code: "UNSUPPORTED_MEDIA", message: "--video is not an MP4 file.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "video" } },
    ["nothing pending"]],
  ["video probe fails", () => draft(put(), [], { media: media({ probe: async () => { throw new Error("exit 1"); } }) }),
    { error: { code: "UNSUPPORTED_MEDIA", message: "--video could not be read as a video (exit 1).", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "video" } },
    ["nothing pending"]],
  ["video has no stream", () => draft(put(), [], { media: media({ probe: async () => ({ ...probed, video: null }) }) }),
    { error: { code: "UNSUPPORTED_MEDIA", message: "--video has no video stream.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "video" } },
    ["nothing pending"]],
  ["video refused by never", () => draft(put("--transcode", "never"), [], { media: media({ probe: async () => hevc }) }),
    { error: { code: "UNSUPPORTED_MEDIA", message: "--video cannot be uploaded as it is: video codec hevc, not h264.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "video", hint: "Leave out --transcode never to upload a converted copy (h264-540-v1)." } },
    ["nothing pending"]],
  ["video conversion fails", () => draft(put("--transcode", "always"), [], { cacheDir: at("cache-fails"), media: media({ transcode: async () => { throw new Error("exit 234"); } }) }),
    { error: { code: "TRANSCODE_FAILED", message: "FFmpeg could not convert --video (exit 234).", exitCode: 11, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending"]],
  ["video too large after conversion", () => draft(put("--transcode", "always"), [], { cacheDir: at("cache-large"), media: media({ transcode: async (_source, target) => writeFile(target, Buffer.alloc(32 * 1024 * 1024 + 1)) }) }),
    { error: { code: "TOO_LARGE", message: "The converted video is 32.0 MiB; the limit is 32.0 MiB. Upload a shorter cut.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "video" } },
    ["nothing pending"]],
  ["media tools missing", () => draft(put(), [], { media: undefined }),
    { error: { code: "MEDIA_TOOLS_MISSING", message: "ffprobe and FFmpeg are not available, so the video cannot be checked or converted.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: "Run npm run build:editor in the repository, or set REELS_PREVIEW_FFMPEG and REELS_PREVIEW_FFPROBE to absolute paths. --transcode never uploads an MP4 without checking it." } },
    ["nothing pending"]],
  ["cover missing", () => draft(put("--cover", at("absent.jpg"))),
    { error: { code: "FILE_UNREADABLE", message: "--cover: ENOENT: no such file or directory, stat '<folder>/absent.jpg'", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage } },
    ["nothing pending"]],
  ["cover too large", () => draft(put("--cover", at("big.jpg"))),
    { error: { code: "TOO_LARGE", message: "--cover is 2.0 MiB; the limit is 2.0 MiB.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "cover" } },
    ["nothing pending"]],
  ["cover of another type", () => draft(put("--cover", at("cover.gif"))),
    { error: { code: "UNSUPPORTED_MEDIA", message: "--cover must be a JPEG, PNG or WebP image.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "cover" } },
    ["nothing pending"]],
  ["copy too large", () => draft(put("--copy-file", at("big.md"))),
    { error: { code: "TOO_LARGE", message: "--copy-file is 0.1 MiB; the limit is 0.1 MiB.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "copy-file" } },
    ["nothing pending"]],
  ["copy unreadable", () => draft(put("--copy-file", at("locked.md"))),
    { error: { code: "FILE_UNREADABLE", message: "--copy-file: EACCES: permission denied, open '<folder>/locked.md'", exitCode: 11, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending"]],
  ["copy not UTF-8", () => draft(put("--copy-file", at("latin1.md"))),
    { error: { code: "UNSUPPORTED_MEDIA", message: "--copy-file is not UTF-8 text.", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "copy" } },
    ["nothing pending"]],
  ["document missing", () => draft(put("--document", at("absent.md"))),
    { error: { code: "FILE_UNREADABLE", message: "--document is not a file: <folder>/absent.md", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage } },
    ["nothing pending"]],
  ["card unknown to the app", () => draft(put(), [], app("CONTENT_NOT_FOUND")),
    { error: { code: "UNKNOWN_CONTENT", message: "No dashboard card has the id content:sample card. A draft goes on an existing card; this command never creates one.", exitCode: 4, retry: "no", writeOutcome: "not_applied", next: ["reels list-projects"] } },
    ["nothing pending"]],
  ["app error with a code", () => draft(put(), [], app("DASHBOARD_BUSY")),
    { error: { code: "DASHBOARD_BUSY", message: "앱 오류", exitCode: 4, retry: "no", writeOutcome: "not_applied", next: ["reels status"] } },
    ["nothing pending"]],
  ["app error with an uncertain code", () => draft(put(), [], app("CONNECTION_LOST")),
    { error: { code: "CONNECTION_LOST", message: "앱 오류", exitCode: 4, retry: "no", writeOutcome: "not_applied", next: ["reels status"] } },
    ["nothing pending"]],
  ["app error without a code", () => draft(put(), [], app("", "그냥 오류")),
    { error: { code: "TOOL_ERROR", message: "그냥 오류", exitCode: 4, retry: "no", writeOutcome: "not_applied", next: ["reels status"] } },
    ["nothing pending"]],
  ["credential: url without key file", () => draft(put(), [], real, { REELS_BRIDGE_URL: origin }),
    { error: { code: "CREDENTIAL_UNAVAILABLE", message: "REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE go together.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: credentialHint } },
    ["nothing pending"]],
  ["credential: key file readable by others", () => draft(put(), [], real, { REELS_BRIDGE_URL: origin, REELS_BRIDGE_KEY_FILE: at("open-key") }),
    { error: { code: "CREDENTIAL_UNAVAILABLE", message: "REELS_BRIDGE_KEY_FILE must be a private (0600) regular file.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: credentialHint } },
    ["nothing pending"]],
  ["credential: key file empty", () => draft(put(), [], real, { REELS_BRIDGE_URL: origin, REELS_BRIDGE_KEY_FILE: at("empty-key") }),
    { error: { code: "CREDENTIAL_UNAVAILABLE", message: "REELS_BRIDGE_KEY_FILE is empty.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: credentialHint } },
    ["nothing pending"]],
  ["credential: address not a URL", () => draft(put(), [], real, { REELS_BRIDGE_URL: "nowhere", REELS_BRIDGE_KEY_FILE: at("key") }),
    { error: { code: "CREDENTIAL_UNAVAILABLE", message: "The bridge credential has no valid site address.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: credentialHint } },
    ["nothing pending"]],
  ["credential: address not https", () => draft(put(), [], real, { REELS_BRIDGE_URL: "http://briefing.example", REELS_BRIDGE_KEY_FILE: at("key") }),
    { error: { code: "CREDENTIAL_UNAVAILABLE", message: "The site address must be https.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: credentialHint } },
    ["nothing pending"]],
  ["credential: no helper", () => draft(put(), [], real, { REELS_BRIDGE_KEYCHAIN_ACCOUNT: "account-name" }),
    { error: { code: "CREDENTIAL_UNAVAILABLE", message: "The mobile bridge is not set up on this Mac: no Keychain helper or no bridge LaunchAgent.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: credentialHint } },
    ["nothing pending"]],
  ["credential: helper fails", () => draft(put(), [], real, { REELS_BRIDGE_KEYCHAIN_ACCOUNT: "account-name", REELS_BRIDGE_KEYCHAIN_HELPER: at("broken-helper") }),
    { error: { code: "CREDENTIAL_UNAVAILABLE", message: "The Keychain helper could not read the bridge credential.", exitCode: 11, retry: "no", writeOutcome: "not_applied", hint: credentialHint } },
    ["nothing pending"]],
  ["site: sign-in redirect", () => draft(put(), [{ status: 302 }]),
    { error: { code: "SITE_AUTH", message: "The site did not accept the bridge credential (it answered a sign-in redirect).", exitCode: 4, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending", "nothing pending"]],
  ["site: key refused", () => draft(put(), [{ status: 401 }]),
    { error: { code: "SITE_AUTH", message: "The site did not accept the bridge credential (401).", exitCode: 4, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending", "nothing pending"]],
  ["site: unreachable", () => draft(put(), [new Error("connect ECONNREFUSED")]),
    { error: { code: "SITE_UNREACHABLE", message: "The briefing site could not be reached (connect ECONNREFUSED).", exitCode: 4, retry: "safe", writeOutcome: "not_applied" } },
    ["nothing pending", "nothing pending"]],
  ["site: unknown card", () => draft(put(), [{ status: 404, body: { error: "UNKNOWN_CONTENT" } }]),
    { error: { code: "UNKNOWN_CONTENT", message: "The site's latest snapshot has no card content:sample card.", exitCode: 4, retry: "no", writeOutcome: "not_applied", next: ["reels list-projects"], hint: unknownCardHint } },
    ["nothing pending", "nothing pending"]],
  ["site: answer not understood", () => draft(put(), [{ status: 200, body: { contentId: "other" } }]),
    { error: { code: "SITE_RESPONSE_INVALID", message: "The site answered a draft this version does not understand.", exitCode: 4, retry: "inspect_first", writeOutcome: "unknown" } },
    ["nothing pending", "nothing pending"]],
  ["site: 500", () => draft(put(), [{ status: 500, body: { error: "BROKEN" } }]),
    { error: { code: "SITE_ERROR", message: "The site answered 500 BROKEN.", exitCode: 4, retry: "safe", writeOutcome: "not_applied" } },
    ["nothing pending", "nothing pending"]],
  ["site: 418", () => draft(put(), [{ status: 418 }]),
    { error: { code: "SITE_ERROR", message: "The site answered 418.", exitCode: 4, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending", "nothing pending"]],
  ["upload: key refused", () => draft(put(), [notFound, { status: 403 }]),
    { error: { code: "SITE_AUTH", message: "The site did not accept the bridge credential (403).", exitCode: 4, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending", "unknown", "unknown"]],
  ["upload: cut off", () => draft(put(), [notFound, new Error("socket hang up")]),
    { error: { code: "UPLOAD_UNCERTAIN", message: "The upload did not finish cleanly (socket hang up), so the site may or may not hold the new draft.", exitCode: 7, retry: "inspect_first", writeOutcome: "unknown", ...inspect } },
    ["nothing pending", "unknown", "unknown"]],
  ["upload: unknown card", () => draft(put(), [notFound, { status: 404, body: { error: "UNKNOWN_CONTENT" } }]),
    { error: { code: "UNKNOWN_CONTENT", message: "The site's latest snapshot has no card content:sample card.", exitCode: 4, retry: "no", writeOutcome: "not_applied", next: ["reels list-projects"], hint: unknownCardHint } },
    ["nothing pending", "unknown", "nothing pending"]],
  ["upload: old site", () => draft(put(), [notFound, notFound]),
    { error: { code: "DRAFTS_UNSUPPORTED", message: "The deployed site does not take drafts yet (its Worker predates this command).", exitCode: 4, retry: "no", writeOutcome: "not_applied", hint: "Deploy the current apps/mobile-briefing to the existing site, then run put again." } },
    ["nothing pending", "unknown", "nothing pending"]],
  ["upload: draft changed", () => draft(put(), [notFound, { status: 412, body: { error: "REVISION_MISMATCH" } }]),
    { error: { code: "REVISION_MISMATCH", message: "The card's draft changed on the site while this upload was prepared.", exitCode: 5, retry: "refresh_first", writeOutcome: "not_applied", next: inspect.next, hint: "Check which draft should stay, then run put again; it reads the current revision itself." } },
    ["nothing pending", "unknown", "nothing pending"]],
  ["upload: too large", () => draft(put(), [notFound, { status: 413, body: { error: "TOO_LARGE", field: "copy" } }]),
    { error: { code: "TOO_LARGE", message: "The site refused the copy (TOO_LARGE).", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage, detail: "copy" } },
    ["nothing pending", "unknown", "nothing pending"]],
  ["upload: unsupported without a body", () => draft(put(), [notFound, { status: 415 }]),
    { error: { code: "UNSUPPORTED_MEDIA", message: "The site refused the upload (415).", exitCode: 2, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage } },
    ["nothing pending", "unknown", "nothing pending"]],
  ["upload: 503", () => draft(put(), [notFound, { status: 503, body: { error: "RELAY_UNAVAILABLE" } }]),
    { error: { code: "SITE_ERROR", message: "The site answered 503 RELAY_UNAVAILABLE to the upload.", exitCode: 4, retry: "inspect_first", writeOutcome: "unknown", ...inspect } },
    ["nothing pending", "unknown", "nothing pending"]],
  ["upload: 428", () => draft(put(), [notFound, { status: 428, body: { error: "PRECONDITION_REQUIRED" } }]),
    { error: { code: "SITE_ERROR", message: "The site answered 428 PRECONDITION_REQUIRED to the upload.", exitCode: 4, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending", "unknown", "nothing pending"]],
  ["upload: another revision", () => draft(put(), [notFound, { status: 200, body: { revision: "0".repeat(64) } }]),
    { error: { code: "REVISION_UNEXPECTED", message: "The site stored a draft whose revision differs from the files sent, so the upload did not arrive intact.", exitCode: 4, retry: "inspect_first", writeOutcome: "applied", ...inspect } },
    ["nothing pending", "unknown", "unknown"]],
  ["read back: unreachable", () => draft(put(), stored(new Error("connect ECONNREFUSED"))),
    { error: { code: "SITE_UNREACHABLE", message: "The briefing site could not be reached (connect ECONNREFUSED).", exitCode: 4, retry: "inspect_first", writeOutcome: "applied", ...inspect } },
    ["nothing pending", "unknown", "stored", "stored"]],
  ["read back: unknown card", () => draft(put(), stored({ status: 404, body: { error: "UNKNOWN_CONTENT" } })),
    { error: { code: "UNKNOWN_CONTENT", message: "The site's latest snapshot has no card content:sample card.", exitCode: 4, retry: "inspect_first", writeOutcome: "applied", ...inspect } },
    ["nothing pending", "unknown", "stored", "stored"]],
  ["read back: key refused", () => draft(put(), stored({ status: 401 })),
    { error: { code: "SITE_AUTH", message: "The site did not accept the bridge credential (401).", exitCode: 4, retry: "inspect_first", writeOutcome: "applied", ...inspect } },
    ["nothing pending", "unknown", "stored", "stored"]],
  ["read back: gone", () => draft(put(), stored(notFound)),
    { error: { code: "VERIFY_FAILED", message: "The site's draft does not match the files sent (revision, video size, cover or copy differ).", exitCode: 4, retry: "inspect_first", writeOutcome: "applied", ...inspect } },
    ["nothing pending", "unknown", "stored", "stored"]],
  ["read back: differs", () => draft(put(), stored("damaged")),
    { error: { code: "VERIFY_FAILED", message: "The site's draft does not match the files sent (revision, video size, cover or copy differ).", exitCode: 4, retry: "inspect_first", writeOutcome: "applied", ...inspect } },
    ["nothing pending", "unknown", "stored", "stored"]],
  ["read back: gone, nothing uploaded", () => draft(put(), ["stored", notFound]),
    { error: { code: "VERIFY_FAILED", message: "The site's draft does not match the files sent (revision, video size, cover or copy differ).", exitCode: 4, retry: "inspect_first", writeOutcome: "none", ...inspect } },
    ["nothing pending", "nothing pending", "nothing pending"]],
  ["download: missing", () => draft(put("--verify-download"), [...stored("stored"), notFound]),
    { error: { code: "VERIFY_FAILED", message: "The video the site serves differs from the file sent.", exitCode: 4, retry: "inspect_first", writeOutcome: "applied", ...inspect } },
    ["nothing pending", "unknown", "stored", "stored", "stored"]],
  ["download: unreachable", () => draft(put("--verify-download"), [...stored("stored"), new Error("reset")]),
    { error: { code: "SITE_UNREACHABLE", message: "The briefing site could not be reached (reset).", exitCode: 4, retry: "safe", writeOutcome: "not_applied" } },
    ["nothing pending", "unknown", "stored", "stored", "stored"]],
  ["download: key refused", () => draft(put("--verify-download"), [...stored("stored"), { status: 302 }]),
    { error: { code: "SITE_AUTH", message: "The site did not accept the bridge credential (it answered a sign-in redirect).", exitCode: 4, retry: "no", writeOutcome: "not_applied" } },
    ["nothing pending", "unknown", "stored", "stored", "stored"]],
  ["stored", () => draft(put(), stored("stored")),
    { data: { contentId: "content:sample card", revision: "54f5eeacda418fbaae66bcf44f72e84fa0662e39c1ad893fe031356d90a6ddd9", unchanged: false, url: "https://briefing.example/?content=content%3Asample%20card", video: { bytes: 136, transcoded: false, checked: true, sourceBytes: 136 }, cover: null, copy: null, replaced: null, verified: "manifest", link: { state: "offline" } } },
    ["nothing pending", "unknown", "stored", "stored"]],
  ["status: 500", () => draft(["status", "--project-id", cardId], [{ status: 500 }]),
    { error: { code: "SITE_ERROR", message: "The site answered 500.", exitCode: 4, retry: "safe", writeOutcome: "none" } },
    ["nothing pending", "nothing pending"]],
  ["status: unreachable", () => draft(["status", "--project-id", cardId], [new Error("connect ECONNREFUSED")]),
    { error: { code: "SITE_UNREACHABLE", message: "The briefing site could not be reached (connect ECONNREFUSED).", exitCode: 4, retry: "safe", writeOutcome: "none" } },
    ["nothing pending", "nothing pending"]],
];

for (const [name, run, expected, trail] of cases)
  // Root reads a file without permissions, so that case says nothing there.
  test("briefing-draft reports: " + name, { skip: name === "copy unreadable" && process.getuid?.() === 0 }, async () => {
    const seen = await run();
    assert.equal(seen.text, JSON.stringify(expected));
    assert.deepEqual(seen.trail, trail);
  });

test("briefing-draft put passes an interruption on and has said that the upload may have arrived", async () => {
  const controller = new AbortController();
  const scope: Scope = { signal: controller.signal };
  let requests = 0;
  await assert.rejects(
    briefingDraftCommand(put("--no-link"), {
      io: { stdin: () => Readable.from([]), stdout() {}, stderr() {}, env: {}, cwd: () => folder },
      root: folder, media: media(), cacheDir: at("cache"), credential: async () => ({ url: origin, token: "synthetic-key" }),
      fetch: async () => {
        if (!requests++) return new Response("{}", { status: 404 });
        controller.abort(new Error("stopped by the user"));
        throw new Error("aborted");
      },
    }, scope),
    (error: unknown) => !(error instanceof CliError) && error instanceof Error && error.message === "stopped by the user",
  );
  assert.equal(requests, 2);
  assert.equal(states[JSON.stringify(scope.inFlight)], "unknown");
});

test("briefing-draft finds FFmpeg and the Keychain helper in the checkout the CLI runs from", async () => {
  const repository = at("repository"), bin = path.join(repository, "native/editor-engine/.build/runtime/bin");
  const helper = path.join(repository, "artifacts/mobile-bridge/keychain");
  await mkdir(path.join(repository, "scripts/mobile-briefing"), { recursive: true });
  await writeFile(path.join(repository, "scripts/mobile-briefing/bridge.mjs"), "");
  await mkdir(bin, { recursive: true });
  await mkdir(path.dirname(helper), { recursive: true });
  const script = (file: string, ...lines: string[]) => writeFile(file, ["#!/bin/sh", ...lines, ""].join("\n"), { mode: 0o755 });
  const probe = {
    format: { format_name: "mov,mp4" },
    streams: [
      { codec_type: "video", codec_name: "hevc", pix_fmt: "yuv420p10le", width: 3840, height: 2160, color_transfer: "arib-std-b67", side_data_list: [{ rotation: -90 }] },
      { codec_type: "audio", codec_name: "aac" },
    ],
  };
  await script(path.join(bin, "ffprobe"), `printf '%s\\n' "$@" > '${at("ffprobe-args")}'`, `echo '${JSON.stringify(probe)}'`);
  await script(path.join(bin, "ffmpeg"), `printf '%s\\n' "$@" > '${at("ffmpeg-args")}'`, `for target; do :; done; cp '${at("draft.mp4")}' "$target"`);
  await script(helper, `printf '%s\\n' "$@" > '${at("helper-args")}'`, `echo '${JSON.stringify({ url: origin + "/ignored", token: "synthetic-key" })}'`);

  const env = { REELS_BRIDGE_KEYCHAIN_ACCOUNT: "account-name" };
  const { text } = await draft(put("--dry-run"), [notFound], {
    credential: undefined, media: undefined, cacheDir: at("cache-real"),
    io: { stdin: () => Readable.from([]), stdout() {}, stderr() {}, env, cwd: () => folder, script: path.join(repository, "dist-cli/reels.mjs") },
  });
  const { data } = JSON.parse(text);
  assert.deepEqual([data.url, data.video.transcoded, data.dryRun], [origin + "/?content=content%3Asample%20card", true, true]);
  const args = async (name: string) => (await readFile(at(name), "utf8")).trim().split("\n");
  assert.deepEqual(await args("helper-args"), ["read", "account-name"]);
  assert.deepEqual(await args("ffprobe-args"), [
    "-v", "error", "-show_entries",
    "format=format_name:stream=codec_type,codec_name,pix_fmt,width,height,color_transfer:stream_side_data=rotation",
    "-of", "json", at("draft.mp4"),
  ]);
  const ffmpeg = await args("ffmpeg-args");
  assert.deepEqual(ffmpeg.slice(0, 8), ["-v", "error", "-nostdin", "-y", "-i", at("draft.mp4"), "-map", "0:V:0"]);
  assert.match(ffmpeg[ffmpeg.indexOf("-vf") + 1], /tonemap/, "the source is HLG");
  assert.match(ffmpeg.at(-1)!, /cache-real\/\.converting-.*\/draft\.mp4$/);
});
