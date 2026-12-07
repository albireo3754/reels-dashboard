/**
 * `reels briefing-draft put|status`: the web draft of one existing content card on the mobile
 * briefing site. `put` uploads a local video (and optionally a cover and copy text) as the card's one
 * active draft, so it plays inside the card's page without a download, and links the local files to the
 * same dashboard card. It never creates a card and never makes a new site.
 *
 * The site half is the Worker's draft API (packages/briefing/draft.ts is the shared contract). This
 * command talks to the site directly with the bridge's own credential, so the upload needs neither the
 * app nor the bridge; only the card link needs the app.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, utimes } from "node:fs/promises";
import { pipeline } from "node:stream/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  draftBridgePath,
  draftCardUrl,
  draftCopyPart,
  draftCoverPath,
  draftEtag,
  draftFields,
  draftLimits,
  draftPath,
  draftRevisionFromDigests,
  draftVideoPath,
  isDraftRevision,
  looksLikeMp4,
  sha256Hex,
  sniffDraftCover,
  type DraftCoverType,
  type DraftManifest,
} from "../../../packages/briefing/model";
import {
  HDR_TRANSFERS,
  PREVIEW_MAX_LONG,
  PREVIEW_MAX_SHORT,
  PREVIEW_PRESET,
  previewOutputArgs,
} from "../../../scripts/mobile-briefing/preview-preset.mjs";
import { callAgent } from "../../shared/lib/agent-socket";
import { errorMessage } from "../../shared/lib/errors";
import { CliError, exitCodes, type ErrorDetails } from "./outcome";
import { localPath, parseOptions, wantsHelp, type CliIO } from "./tool-command";

const run = promisify(execFile);

export const briefingDraftCommands = ["put", "status"] as const;
export const briefingDraftOptions = {
  "project-id": { type: "string" },
  video: { type: "string" },
  cover: { type: "string" },
  "copy-file": { type: "string" },
  document: { type: "string" },
  transcode: { type: "string" },
  "no-link": { type: "boolean" },
  "dry-run": { type: "boolean" },
  "verify-download": { type: "boolean" },
} as const;
export const briefingDraftUsage =
  "reels briefing-draft put --project-id <id> --video <file> [--cover <file>] [--copy-file <file>] [--document <file>] [--transcode auto|always|never] [--no-link] [--dry-run] [--verify-download] | reels briefing-draft status --project-id <id>";
export const briefingDraftHelp = `Usage: reels briefing-draft put --project-id <id> --video <file> [options]
       reels briefing-draft status --project-id <id>
The web draft of one existing content card on the mobile briefing site: the video plays inside the
card's page (data.url) without a download, with the Mac off too. One active draft per card; put
replaces it. Never creates a card, never makes another site, and the site stays owner-only.
put:
  --project-id       The dashboard card id (reels list-projects), e.g. content:sample.
  --video            Local video. Uploaded as H.264 MP4 within 540x960 (${PREVIEW_PRESET}), at most 32 MiB.
  --cover            JPEG, PNG or WebP poster, at most 2 MiB.
  --copy-file        UTF-8 text shown under the video (caption, comment drafts), at most 64 KiB.
  --document         A document to link to the card with the video and cover; it is not uploaded.
  --transcode        auto (default): upload the file as it is when it already fits, else a converted
                     copy. always: convert. never: upload as it is or fail. The copy of a source file
                     is kept in the user cache, so the same file gives the same revision again.
  --no-link          Upload only. Otherwise the video, cover and --document are linked to the card
                     (roles draft, cover, document) when they are not linked yet; this needs the app.
  --dry-run          Check everything and print what would happen; no upload and no link.
  --verify-download  After the upload, download the video and cover again and compare their hashes.
status: the card's active draft on the site (data.draft is null when there is none). Reads only.
The same files give the same data.revision, so repeating put is safe: it answers unchanged true.
data.link.state is linked, already, skipped (--no-link), offline (app closed: upload done, link not)
or failed (data.link.code says why); the upload result stands in every case.
The site address and key are the bridge's own (Keychain); never pass a key here. Works without the app.
Example: reels briefing-draft put --project-id content:sample --video ./draft.mp4 --cover ./cover.jpg --copy-file ./copy.md
Example: reels briefing-draft status --project-id content:sample`;
export const briefingDraftWords = () => [
  ...briefingDraftCommands,
  ...Object.keys(briefingDraftOptions).map((name) => "--" + name),
  "auto",
  "always",
  "never",
  "--help",
];
export const briefingDraftValueWords = () =>
  Object.entries(briefingDraftOptions)
    .filter(([, { type }]) => type !== "boolean")
    .map(([name]) => "--" + name);

type Credential = { url: string; token: string };
export type VideoProbe = {
  /** Container names as ffprobe reports them, e.g. "mov,mp4,m4a,3gp,3g2,mj2". */
  format: string;
  video: { codec: string; pixelFormat: string; width: number; height: number; rotation: number; transfer: string } | null;
  audioCodecs: string[];
};
/** ffprobe and FFmpeg, replaceable in tests. */
export type MediaTools = {
  probe(file: string, signal: AbortSignal): Promise<VideoProbe>;
  /** Writes the h264-540-v1 derivative of source to target. */
  transcode(source: string, target: string, hdr: boolean, signal: AbortSignal): Promise<void>;
};
type AgentCall = (name: string, args: unknown) => Promise<any>;
export type BriefingDraftContext = {
  io: CliIO;
  /** The app profile, for the card link. */
  root: string;
  /** Test seams; the CLI passes none of them. */
  fetch?: typeof fetch;
  credential?: () => Promise<Credential>;
  media?: MediaTools | null;
  agent?: AgentCall;
  /** Where converted videos are kept. Default: ~/Library/Caches/Reels Dashboard/briefing-draft. */
  cacheDir?: string;
};
export type BriefingDraftScope = {
  readOnly?: boolean;
  inFlight?: ErrorDetails;
  signal: AbortSignal;
};

const notApplied = { writeOutcome: "not_applied" } as const;
const fail = (code: string, message: string, details: ErrorDetails = {}) =>
  new CliError(code, message, { exitCode: exitCodes.toolError, retry: "no", ...notApplied, ...details });
const badInput = (code: string, message: string, details: ErrorDetails = {}) =>
  fail(code, message, { exitCode: exitCodes.usage, retry: "fix_input", usage: briefingDraftUsage, ...details });
const localFailure = (code: string, message: string, details: ErrorDetails = {}) =>
  fail(code, message, { exitCode: exitCodes.localIo, ...details });
const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + " MiB";
const statusCommand = (projectId: string) =>
  "reels briefing-draft status --project-id " + (/^[\w@%+=:,./-]+$/.test(projectId) ? projectId : "'" + projectId.replaceAll("'", "'\\''") + "'");

/** The checkout this CLI runs from: dist-cli/reels.mjs or src/app/cli/main.ts both sit under it. */
async function repositoryRoot(script: string | undefined) {
  let folder = script ? path.dirname(script) : process.cwd();
  for (let depth = 0; depth < 6; depth++) {
    if (await stat(path.join(folder, "scripts/mobile-briefing/bridge.mjs")).then((info) => info.isFile(), () => false)) return folder;
    const parent = path.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return null;
}

const bridgeAgent = "com.rosy.reels-mobile-bridge";
/** The Keychain account the bridge LaunchAgent passes to bridge.mjs. */
async function bridgeAccount(env: NodeJS.ProcessEnv) {
  if (env.REELS_BRIDGE_KEYCHAIN_ACCOUNT) return env.REELS_BRIDGE_KEYCHAIN_ACCOUNT;
  const plist = path.join(homedir(), "Library/LaunchAgents", bridgeAgent + ".plist");
  try {
    const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]);
    const args: unknown = JSON.parse(stdout).ProgramArguments;
    if (Array.isArray(args)) {
      const index = args.findIndex((arg) => typeof arg === "string" && arg.endsWith("mobile-briefing/bridge.mjs"));
      const account = index < 0 ? undefined : args[index + 1];
      if (typeof account === "string" && account) return account;
    }
  } catch {}
  return null;
}

const unavailable = (message: string) =>
  localFailure("CREDENTIAL_UNAVAILABLE", message, {
    hint: "The bridge's site address and key come from the Keychain (the " + bridgeAgent + " LaunchAgent names the account). Tests set REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE (0600). Never pass a key as an argument.",
  });
function siteOrigin(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw unavailable("The bridge credential has no valid site address.");
  }
  const loopback = parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !loopback) throw unavailable("The site address must be https.");
  return parsed.origin;
}
/** The same sources as scripts/mobile-briefing/bridge.mjs: an injected URL and key file, or the Keychain helper. */
async function readCredential({ env, script }: CliIO): Promise<Credential> {
  const url = env.REELS_BRIDGE_URL,
    keyFile = env.REELS_BRIDGE_KEY_FILE;
  if (url || keyFile) {
    if (!url || !keyFile) throw unavailable("REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE go together.");
    const info = await lstat(keyFile).catch(() => null);
    if (!info?.isFile() || info.mode & 0o077) throw unavailable("REELS_BRIDGE_KEY_FILE must be a private (0600) regular file.");
    const token = (await readFile(keyFile, "utf8")).trim();
    if (!token) throw unavailable("REELS_BRIDGE_KEY_FILE is empty.");
    return { url, token };
  }
  const root = await repositoryRoot(script);
  const helper = env.REELS_BRIDGE_KEYCHAIN_HELPER ?? (root ? path.join(root, "artifacts/mobile-bridge/keychain") : null);
  const account = await bridgeAccount(env);
  if (!helper || !account) throw unavailable("The mobile bridge is not set up on this Mac: no Keychain helper or no bridge LaunchAgent.");
  try {
    const { stdout } = await run(helper, ["read", account], { maxBuffer: 64 * 1024 });
    const value = JSON.parse(stdout) as Partial<Credential>;
    if (typeof value.url !== "string" || typeof value.token !== "string" || !value.token) throw new Error("incomplete");
    return { url: value.url, token: value.token };
  } catch {
    // The helper's own output can name the account; none of it is repeated.
    throw unavailable("The Keychain helper could not read the bridge credential.");
  }
}

function tool(binary: string, args: string[], signal: AbortSignal, capture: boolean) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"], signal });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve(output) : reject(new Error("exit " + code))));
  });
}
/** The editor runtime's ffprobe and FFmpeg, the ones the bridge's preview worker runs. */
async function editorMedia({ env, script }: CliIO): Promise<MediaTools | null> {
  const root = await repositoryRoot(script);
  const runtime = root ? path.join(root, "native/editor-engine/.build/runtime/bin") : null;
  const ffmpeg = env.REELS_PREVIEW_FFMPEG ?? (runtime && path.join(runtime, "ffmpeg"));
  const ffprobe = env.REELS_PREVIEW_FFPROBE ?? (runtime && path.join(runtime, "ffprobe"));
  const usable = async (file: string | null): Promise<boolean> =>
    !!file && path.isAbsolute(file) && (await stat(file).then((info) => info.isFile(), () => false));
  if (!ffmpeg || !ffprobe || !(await usable(ffmpeg)) || !(await usable(ffprobe))) return null;
  return {
    async probe(file, signal) {
      const data = JSON.parse(
        await tool(ffprobe, ["-v", "error", "-show_entries",
          "format=format_name:stream=codec_type,codec_name,pix_fmt,width,height,color_transfer:stream_side_data=rotation",
          "-of", "json", file], signal, true),
      ) as { format?: { format_name?: string }; streams?: any[] };
      const streams = data.streams ?? [];
      const video = streams.find((stream) => stream.codec_type === "video");
      const rotation = Number(video?.side_data_list?.find((side: any) => side.rotation !== undefined)?.rotation ?? 0);
      return {
        format: data.format?.format_name ?? "",
        video: video
          ? { codec: String(video.codec_name ?? ""), pixelFormat: String(video.pix_fmt ?? ""), width: Number(video.width), height: Number(video.height),
              rotation: Number.isFinite(rotation) ? rotation : 0, transfer: String(video.color_transfer ?? "") }
          : null,
        audioCodecs: streams.filter((stream) => stream.codec_type === "audio").map((stream) => String(stream.codec_name ?? "")),
      };
    },
    async transcode(source, target, hdr, signal) {
      await tool(ffmpeg, ["-v", "error", "-nostdin", "-y", "-i", source, ...previewOutputArgs(hdr), target], signal, false);
    },
  };
}

/** Whether moov comes before mdat, so a browser can start playing from the first bytes. */
export async function startsWithMoov(file: string) {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(16);
    for (let offset = 0; offset + 8 <= size; ) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) return false;
      const type = header.toString("latin1", 4, 8);
      if (type === "moov") return true;
      if (type === "mdat") return false;
      let length = header.readUInt32BE(0);
      if (length === 1) {
        if (bytesRead < 16) return false;
        length = Number(header.readBigUInt64BE(8));
      } else if (length === 0) return false;
      if (!Number.isSafeInteger(length) || length < 8) return false;
      offset += length;
    }
    return false;
  } finally {
    await handle.close();
  }
}

/** Why a file cannot go up as it is, or null when it already is an h264-540-v1 style MP4. */
export function uploadBlocker(probe: VideoProbe, bytes: number, faststart: boolean): string | null {
  const { video } = probe;
  if (!video) return "no video stream";
  if (!probe.format.split(",").includes("mp4")) return "not an MP4 file";
  if (video.codec !== "h264") return "video codec " + (video.codec || "unknown") + ", not h264";
  // yuvj420p is the same 8-bit 4:2:0 with full-range levels; browsers play both.
  if (video.pixelFormat !== "yuv420p" && video.pixelFormat !== "yuvj420p") return "pixel format " + (video.pixelFormat || "unknown") + ", not yuv420p";
  if (HDR_TRANSFERS.includes(video.transfer)) return "HDR video";
  const turned = Math.abs(video.rotation) % 180 === 90;
  const [width, height] = turned ? [video.height, video.width] : [video.width, video.height];
  const [long, short] = width >= height ? [width, height] : [height, width];
  if (long > PREVIEW_MAX_LONG || short > PREVIEW_MAX_SHORT) return width + "x" + height + " is larger than " + PREVIEW_MAX_SHORT + "x" + PREVIEW_MAX_LONG;
  if (probe.audioCodecs.some((codec) => codec !== "aac")) return "audio codec " + probe.audioCodecs.join(",") + ", not aac";
  if (!faststart) return "the index (moov) is at the end of the file";
  if (bytes > draftLimits.videoBytes) return mib(bytes) + " is over " + mib(draftLimits.videoBytes);
  return null;
}

async function readLocal(file: string, flag: string, limit?: number, allowEmpty = false) {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    throw badInput("FILE_UNREADABLE", flag + ": " + errorMessage(error));
  }
  if (!info.isFile()) throw badInput("FILE_UNREADABLE", flag + " is not a file: " + file);
  if (!info.size && !allowEmpty) throw badInput("FILE_UNREADABLE", flag + " is empty: " + file);
  if (limit !== undefined && info.size > limit)
    throw badInput("TOO_LARGE", flag + " is " + mib(info.size) + "; the limit is " + mib(limit) + ".", { detail: flag.slice(2) });
  try {
    return new Uint8Array(await readFile(file));
  } catch (error) {
    throw localFailure("FILE_UNREADABLE", flag + ": " + errorMessage(error));
  }
}

const keptConversions = 6;
/**
 * The converted copy of one source file. FFmpeg does not write the same bytes twice, so without this a
 * repeated put of the same file would be a new revision and a new upload each time. The copy is kept
 * under the source's sha256 and the preset; only the newest few stay.
 */
async function convertOnce(source: string, hdr: boolean, media: MediaTools, cacheDir: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(source), hash, { signal });
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const name = hash.digest("hex") + "-" + PREVIEW_PRESET + ".mp4";
  const kept = path.join(cacheDir, name);
  const cached = await readFile(kept).catch(() => null);
  if (cached?.byteLength && looksLikeMp4(cached)) {
    const now = new Date();
    await utimes(kept, now, now).catch(() => {});
    return new Uint8Array(cached);
  }
  const folder = await mkdtemp(path.join(cacheDir, ".converting-"));
  try {
    const target = path.join(folder, "draft.mp4");
    try {
      await media.transcode(source, target, hdr, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw localFailure("TRANSCODE_FAILED", "FFmpeg could not convert --video (" + errorMessage(error) + ").");
    }
    const bytes = new Uint8Array(await readFile(target));
    // Over the limit is not kept: a shorter cut is another source file anyway.
    if (bytes.byteLength <= draftLimits.videoBytes) {
      await chmod(target, 0o600);
      await rename(target, kept);
      const entries = await Promise.all(
        (await readdir(cacheDir)).filter((file) => file.endsWith(".mp4")).map(async (file) => ({ file, at: (await stat(path.join(cacheDir, file)).catch(() => null))?.mtimeMs ?? 0 })),
      );
      for (const { file } of entries.sort((a, b) => b.at - a.at).slice(keptConversions)) await rm(path.join(cacheDir, file), { force: true });
    }
    return bytes;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

type Prepared = { bytes: Uint8Array<ArrayBuffer>; transcoded: boolean; checked: boolean; sourceBytes: number };
async function prepareVideo(source: string, mode: "auto" | "always" | "never", media: MediaTools | null, cacheDir: string, signal: AbortSignal): Promise<Prepared> {
  const info = await stat(source).catch((error) => {
    throw badInput("FILE_UNREADABLE", "--video: " + errorMessage(error));
  });
  if (!info.isFile() || !info.size) throw badInput("FILE_UNREADABLE", "--video is not a readable file: " + source);
  const sourceBytes = info.size;
  const asIs = async (checked: boolean): Promise<Prepared> => {
    const bytes = await readLocal(source, "--video", draftLimits.videoBytes);
    if (!looksLikeMp4(bytes)) throw badInput("UNSUPPORTED_MEDIA", "--video is not an MP4 file.", { detail: "video" });
    return { bytes, transcoded: false, checked, sourceBytes };
  };
  if (!media) {
    if (mode === "never") return asIs(false);
    throw localFailure("MEDIA_TOOLS_MISSING", "ffprobe and FFmpeg are not available, so the video cannot be checked or converted.", {
      hint: "Run npm run build:editor in the repository, or set REELS_PREVIEW_FFMPEG and REELS_PREVIEW_FFPROBE to absolute paths. --transcode never uploads an MP4 without checking it.",
    });
  }
  let probe: VideoProbe;
  try {
    probe = await media.probe(source, signal);
  } catch (error) {
    signal.throwIfAborted();
    throw badInput("UNSUPPORTED_MEDIA", "--video could not be read as a video (" + errorMessage(error) + ").", { detail: "video" });
  }
  if (!probe.video) throw badInput("UNSUPPORTED_MEDIA", "--video has no video stream.", { detail: "video" });
  const blocker = uploadBlocker(probe, sourceBytes, probe.format.split(",").includes("mp4") && (await startsWithMoov(source)));
  if (mode !== "always" && !blocker) return asIs(true);
  if (mode === "never")
    throw badInput("UNSUPPORTED_MEDIA", "--video cannot be uploaded as it is: " + blocker + ".", {
      detail: "video",
      hint: "Leave out --transcode never to upload a converted copy (" + PREVIEW_PRESET + ").",
    });
  const bytes = await convertOnce(source, HDR_TRANSFERS.includes(probe.video.transfer), media, cacheDir, signal);
  if (bytes.byteLength > draftLimits.videoBytes)
    throw badInput("TOO_LARGE", "The converted video is " + mib(bytes.byteLength) + "; the limit is " + mib(draftLimits.videoBytes) + ". Upload a shorter cut.", { detail: "video" });
  return { bytes, transcoded: true, checked: true, sourceBytes };
}

type SiteReply = { status: number; body: any };
function siteClient(credential: Credential, fetcher: typeof fetch, scope: BriefingDraftScope) {
  const origin = siteOrigin(credential.url);
  const headers = { "OAI-Sites-Authorization": "Bearer " + credential.token, "X-Reels-Bridge-Key": credential.token };
  async function send(route: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const response = await fetcher(new URL(route, origin), {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      redirect: "manual",
      signal: AbortSignal.any([scope.signal, AbortSignal.timeout(timeoutMs)]),
    });
    // The Sites front door answers a sign-in redirect when it does not accept the service token.
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw fail("SITE_AUTH", "The site did not accept the bridge credential (it answered a sign-in redirect).");
    }
    return response;
  }
  return {
    origin,
    async json(route: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<SiteReply> {
      const response = await send(route, init, timeoutMs);
      let body: any = null;
      try {
        body = await response.json();
      } catch {}
      if (response.status === 401 || response.status === 403)
        throw fail("SITE_AUTH", "The site did not accept the bridge credential (" + response.status + ").");
      return { status: response.status, body };
    },
    async bytes(route: string, timeoutMs = 300_000) {
      const response = await send(route, {}, timeoutMs);
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
type Site = ReturnType<typeof siteClient>;

const unreachable = (error: unknown, scope: BriefingDraftScope) => {
  if (error instanceof CliError) return error;
  scope.signal.throwIfAborted();
  return fail("SITE_UNREACHABLE", "The briefing site could not be reached (" + errorMessage(error) + ").", { retry: "safe" });
};
const unknownContent = (projectId: string, where: "dashboard" | "site") =>
  fail("UNKNOWN_CONTENT", where === "dashboard"
    ? "No dashboard card has the id " + projectId + ". A draft goes on an existing card; this command never creates one."
    : "The site's latest snapshot has no card " + projectId + ".", {
    next: ["reels list-projects"],
    ...(where === "site" ? { hint: "A card made a moment ago reaches the site with the next sync (about a minute, with the app and the bridge running). Capture groups (capture:...) take no draft." } : {}),
  });

function manifestOf(body: any, projectId: string): DraftManifest {
  if (body && body.contentId === projectId && isDraftRevision(body.revision) && Number.isSafeInteger(body.video?.bytes) &&
    typeof body.hasCover === "boolean" && (body.copy === null || typeof body.copy === "string") && typeof body.updatedAt === "string")
    return body as DraftManifest;
  throw fail("SITE_RESPONSE_INVALID", "The site answered a draft this version does not understand.", { retry: "inspect_first", writeOutcome: "unknown" });
}
/** The card's active draft, or null. An older Worker without drafts also answers 404 here. */
async function readManifest(site: Site, projectId: string, scope: BriefingDraftScope): Promise<DraftManifest | null> {
  let reply: SiteReply;
  try {
    reply = await site.json(draftPath(projectId));
  } catch (error) {
    throw unreachable(error, scope);
  }
  if (reply.status === 200) return manifestOf(reply.body, projectId);
  if (reply.status === 404 && reply.body?.error === "UNKNOWN_CONTENT") throw unknownContent(projectId, "site");
  if (reply.status === 404) return null;
  throw fail("SITE_ERROR", "The site answered " + reply.status + (reply.body?.error ? " " + reply.body.error : "") + ".", { retry: reply.status >= 500 ? "safe" : "no" });
}
const draftSummary = (manifest: DraftManifest) => ({
  revision: manifest.revision,
  video: manifest.video,
  hasCover: manifest.hasCover,
  copyBytes: manifest.copy === null ? 0 : Buffer.byteLength(manifest.copy),
  updatedAt: manifest.updatedAt,
});

type Resource = { role: string; path: string; label: string };
type Card = { project: Record<string, any> & { id: string; resources?: Resource[] }; updatedAt: string };
type Link =
  | { state: "skipped" | "offline" }
  | { state: "already" | "linked"; added: { role: string; label: string }[] }
  | { state: "failed"; code: string; message: string };
const agentCode = (error: unknown) => {
  const explicit = (error as { code?: unknown } | null)?.code;
  if (typeof explicit === "string") return explicit;
  const text = errorMessage(error);
  return text === "Unauthorized agent request" ? "APP_OFFLINE" : (/^([A-Z][A-Z0-9_]+)(?::|$)/.exec(text)?.[1] ?? "TOOL_ERROR");
};
const agentText = (error: unknown) => errorMessage(error).replace(/^[A-Z][A-Z0-9_]+:\s*/, "");
/** The card as the running app has it; null when the app cannot be called. */
async function readCard(agent: AgentCall, projectId: string): Promise<Card | null> {
  try {
    return (await agent("reels_get_content", { projectId })) as Card;
  } catch (error) {
    const code = agentCode(error);
    if (code === "APP_OFFLINE") return null;
    if (code === "CONTENT_NOT_FOUND") throw unknownContent(projectId, "dashboard");
    throw fail(code, agentText(error), { next: ["reels status"] });
  }
}
const real = (file: string) => realpath(file).catch(() => path.resolve(file));
/** The wanted files the card does not link yet, under any role. */
async function missingLinks(card: Card, wanted: Resource[]) {
  const linked = new Set(await Promise.all((card.project.resources ?? []).map((resource) => real(resource.path))));
  const missing: Resource[] = [];
  for (const resource of wanted) {
    const target = await real(resource.path);
    if (linked.has(target)) continue;
    linked.add(target);
    missing.push({ ...resource, path: target });
  }
  return missing;
}
const added = (resources: Resource[]) => resources.map(({ role, label }) => ({ role, label }));
/** Adds the missing files to the existing card, keeping every other field as the app holds it. */
async function linkCard(agent: AgentCall, projectId: string, wanted: Resource[], first: Card): Promise<Link> {
  let card = first;
  for (let attempt = 0; ; attempt++) {
    const missing = await missingLinks(card, wanted);
    if (!missing.length) return { state: "already", added: [] };
    const { project } = card;
    const content = {
      id: project.id, title: project.title, date: project.date, dateBasis: project.dateBasis, stage: project.stage,
      nextAction: project.nextAction ?? "", publicURL: project.publicURL ?? "", localNotes: project.localNotes ?? "",
      resources: [...(project.resources ?? []).map(({ role, path: file, label }) => ({ role, path: file, label })), ...missing],
    };
    try {
      await agent("reels_upsert_content", { content, expectedUpdatedAt: card.updatedAt });
      return { state: "linked", added: added(missing) };
    } catch (error) {
      const code = agentCode(error);
      if (code === "APP_OFFLINE") return { state: "offline" };
      // Another writer saved the dashboard in between: read the card again once, never overwrite blind.
      if (code === "STALE_DASHBOARD" && attempt === 0) {
        let fresh: Card | null;
        try {
          fresh = await readCard(agent, projectId);
        } catch (again) {
          return { state: "failed", code: agentCode(again), message: agentText(again) };
        }
        if (!fresh) return { state: "offline" };
        card = fresh;
        continue;
      }
      return { state: "failed", code, message: agentText(error) };
    }
  }
}

async function put(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  const { io } = context;
  const options = parseOptions(args, briefingDraftOptions, briefingDraftUsage);
  const projectId = options["project-id"];
  if (!projectId) throw badInput("USAGE", "put needs --project-id.");
  if (!options.video) throw badInput("USAGE", "put needs --video.");
  const mode = options.transcode ?? "auto";
  if (mode !== "auto" && mode !== "always" && mode !== "never") throw badInput("USAGE", "--transcode must be auto, always or never.");
  const dryRun = !!options["dry-run"];
  scope.readOnly = dryRun;
  const videoPath = localPath(options.video, "--video", io);
  const coverPath = options.cover === undefined ? null : localPath(options.cover, "--cover", io);
  const copyPath = options["copy-file"] === undefined ? null : localPath(options["copy-file"], "--copy-file", io);
  const documentPath = options.document === undefined ? null : localPath(options.document, "--document", io);

  const cover = coverPath && (await readLocal(coverPath, "--cover", draftLimits.coverBytes));
  const coverType: DraftCoverType | null = cover ? sniffDraftCover(cover) : null;
  if (cover && !coverType) throw badInput("UNSUPPORTED_MEDIA", "--cover must be a JPEG, PNG or WebP image.", { detail: "cover" });
  // An empty copy file is no copy, as in the contract: the part is left out and the revision does not count it.
  const copyFile = copyPath && (await readLocal(copyPath, "--copy-file", draftLimits.copyBytes, true));
  const copy = copyFile && copyFile.byteLength ? copyFile : null;
  if (copy)
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(copy);
    } catch {
      throw badInput("UNSUPPORTED_MEDIA", "--copy-file is not UTF-8 text.", { detail: "copy" });
    }
  if (documentPath && !(await stat(documentPath).then((info) => info.isFile(), () => false)))
    throw badInput("FILE_UNREADABLE", "--document is not a file: " + documentPath);

  const agent: AgentCall = context.agent ?? ((name, input) => callAgent(context.root, name, input, { signal: scope.signal }));
  const linking = !options["no-link"];
  const card = linking ? await readCard(agent, projectId) : null;
  const wanted: Resource[] = [
    { role: "draft", path: videoPath, label: path.basename(videoPath) },
    ...(coverPath ? [{ role: "cover", path: coverPath, label: path.basename(coverPath) }] : []),
    ...(documentPath ? [{ role: "document", path: documentPath, label: path.basename(documentPath) }] : []),
  ];

  const media = context.media === undefined ? await editorMedia(io) : context.media;
  const cacheDir = context.cacheDir ?? io.env.REELS_DRAFT_CACHE ?? path.join(homedir(), "Library/Caches/Reels Dashboard/briefing-draft");
  const video = await prepareVideo(videoPath, mode, media, cacheDir, scope.signal);
  const revision = await draftRevisionFromDigests({
    video: await sha256Hex(video.bytes),
    cover: cover ? await sha256Hex(cover) : null,
    copy: copy ? await sha256Hex(copy) : null,
  });
  const site = siteClient(await (context.credential ?? (() => readCredential(io)))(), context.fetch ?? fetch, scope);
  const current = await readManifest(site, projectId, scope);
  const unchanged = current?.revision === revision;
  const result = {
    contentId: projectId,
    revision,
    unchanged,
    url: draftCardUrl(site.origin, projectId),
    video: { bytes: video.bytes.byteLength, transcoded: video.transcoded, checked: video.checked, sourceBytes: video.sourceBytes },
    cover: cover ? { bytes: cover.byteLength, type: coverType } : null,
    copy: copy ? { bytes: copy.byteLength } : null,
    replaced: unchanged ? null : (current?.revision ?? null),
  };
  if (dryRun) {
    const missing = card ? await missingLinks(card, wanted) : [];
    return {
      data: {
        ...result,
        dryRun: true,
        link: !linking ? { state: "skipped" } : !card ? { state: "offline" } : { state: missing.length ? "would_link" : "already", added: added(missing) },
      },
    };
  }

  const inspect = { next: [statusCommand(projectId)], hint: "Repeating the same put is safe: the same files answer unchanged true." };
  if (!unchanged) {
    const form = new FormData();
    form.set(draftFields.video, new Blob([video.bytes], { type: "video/mp4" }), "draft.mp4");
    if (cover && coverType) form.set(draftFields.cover, new Blob([cover], { type: coverType }), "cover");
    if (copy) form.set(draftFields.copy, new Blob([copy], { type: draftCopyPart.type }), draftCopyPart.fileName);
    scope.inFlight = { retry: "inspect_first", writeOutcome: "unknown", ...inspect };
    let reply: SiteReply;
    try {
      reply = await site.json(draftBridgePath(projectId), {
        method: "PUT",
        body: form,
        headers: current ? { "If-Match": draftEtag(current.revision) } : { "If-None-Match": "*" },
      }, 600_000);
    } catch (error) {
      if (error instanceof CliError) throw error;
      scope.signal.throwIfAborted();
      throw fail("UPLOAD_UNCERTAIN", "The upload did not finish cleanly (" + errorMessage(error) + "), so the site may or may not hold the new draft.", {
        exitCode: exitCodes.uncertain, retry: "inspect_first", writeOutcome: "unknown", ...inspect,
      });
    }
    const code = reply.body?.error as string | undefined;
    if (reply.status !== 200) {
      scope.inFlight = undefined;
      if (reply.status === 404 && code === "UNKNOWN_CONTENT") throw unknownContent(projectId, "site");
      if (reply.status === 404)
        throw fail("DRAFTS_UNSUPPORTED", "The deployed site does not take drafts yet (its Worker predates this command).", { hint: "Deploy the current apps/mobile-briefing to the existing site, then run put again." });
      if (reply.status === 412)
        throw fail("REVISION_MISMATCH", "The card's draft changed on the site while this upload was prepared.", {
          exitCode: exitCodes.conflict, retry: "refresh_first", next: [statusCommand(projectId)],
          hint: "Check which draft should stay, then run put again; it reads the current revision itself.",
        });
      if (reply.status === 413 || reply.status === 415)
        throw badInput(code ?? "UNSUPPORTED_MEDIA", "The site refused the " + (reply.body?.field ?? "upload") + " (" + (code ?? reply.status) + ").", { detail: reply.body?.field });
      throw fail("SITE_ERROR", "The site answered " + reply.status + (code ? " " + code : "") + " to the upload.", reply.status >= 500 ? { retry: "inspect_first", writeOutcome: "unknown", ...inspect } : {});
    }
    if (reply.body?.revision !== revision)
      throw fail("REVISION_UNEXPECTED", "The site stored a draft whose revision differs from the files sent, so the upload did not arrive intact.", {
        retry: "inspect_first", writeOutcome: "applied", ...inspect,
      });
  }
  const applied: ErrorDetails = { retry: "inspect_first", writeOutcome: unchanged ? "none" : "applied", ...inspect };
  scope.inFlight = unchanged ? undefined : applied;

  // What the site now serves, read back: the server hashed the bytes it received itself.
  const stored = await readManifest(site, projectId, scope).catch((error) => {
    throw error instanceof CliError ? new CliError(error.code, error.message, { ...error.details, ...applied }) : error;
  });
  // The Worker keeps a byte order mark as part of the text, so the comparison keeps it too.
  const expectedCopy = copy ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(copy) : null;
  if (!stored || stored.revision !== revision || stored.video.bytes !== video.bytes.byteLength || stored.hasCover !== !!cover || stored.copy !== expectedCopy)
    throw fail("VERIFY_FAILED", "The site's draft does not match the files sent (revision, video size, cover or copy differ).", applied);
  let verified: "manifest" | "download" = "manifest";
  if (options["verify-download"]) {
    const check = async (route: string, bytes: Uint8Array, name: string) => {
      const served = await site.bytes(route).catch((error) => {
        throw unreachable(error, scope);
      });
      if (!served || (await sha256Hex(served)) !== (await sha256Hex(bytes)))
        throw fail("VERIFY_FAILED", "The " + name + " the site serves differs from the file sent.", applied);
    };
    await check(draftVideoPath(projectId, revision), video.bytes, "video");
    if (cover) await check(draftCoverPath(projectId, revision), cover, "cover");
    verified = "download";
  }

  const link: Link = !linking ? { state: "skipped" } : !card ? { state: "offline" } : await linkCard(agent, projectId, wanted, card);
  return { data: { ...result, verified, link } };
}

async function status(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  scope.readOnly = true;
  const options = parseOptions(args, { "project-id": briefingDraftOptions["project-id"] }, briefingDraftUsage);
  const projectId = options["project-id"];
  if (!projectId) throw badInput("USAGE", "status needs --project-id.");
  const site = siteClient(await (context.credential ?? (() => readCredential(context.io)))(), context.fetch ?? fetch, scope);
  const manifest = await readManifest(site, projectId, scope);
  return { data: { contentId: projectId, url: draftCardUrl(site.origin, projectId), draft: manifest ? draftSummary(manifest) : null } };
}

export async function briefingDraftCommand(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  const [command, ...rest] = args;
  if (command === undefined || wantsHelp(args, briefingDraftOptions)) {
    scope.readOnly = true;
    return { data: { help: briefingDraftHelp } };
  }
  if (command === "put") return put(rest, context, scope);
  if (command === "status") return status(rest, context, scope);
  throw badInput("USAGE", command.startsWith("-") ? "briefing-draft needs put or status first." : "Unknown briefing-draft command '" + command + "'. Use put or status.");
}
