import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { draftLimits, looksLikeMp4 } from "../../../packages/briefing/model";
import {
  HDR_TRANSFERS,
  PREVIEW_MAX_LONG,
  PREVIEW_MAX_SHORT,
  PREVIEW_PRESET,
  previewOutputArgs,
} from "../../../scripts/mobile-briefing/preview-preset.mjs";
import { errorMessage } from "../../shared/lib/errors";
import {
  badInput,
  localFailure,
  mib,
  readLocal,
  repositoryRoot,
  type MediaTools,
  type VideoProbe,
} from "./briefing-draft-types";
import type { CliIO } from "./tool-command";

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
export async function editorMedia({ env, script }: CliIO): Promise<MediaTools | null> {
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

export type Prepared = { bytes: Uint8Array<ArrayBuffer>; transcoded: boolean; checked: boolean; sourceBytes: number };
export async function prepareVideo(source: string, mode: "auto" | "always" | "never", media: MediaTools | null, cacheDir: string, signal: AbortSignal): Promise<Prepared> {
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
