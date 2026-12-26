import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { draftLimits, looksLikeMp4 } from "../../../packages/briefing/model";
import { PREVIEW_PRESET } from "../../engine/media/preview-preset.mjs";
import { isHdr, previewBlocker, startsWithMoov, type PreviewTools, type VideoProbe } from "../../engine/media/preview-video";
import { errorMessage } from "../../shared/lib/errors";
import { badInput, localFailure } from "./briefing-draft-error";
import { mib, readGivenFile, type GivenFile } from "./briefing-draft-files";

/** Why a file cannot go up as it is, or null when it already is an h264-540-v1 style MP4 within the size limit. */
export const uploadBlocker = (probe: VideoProbe, bytes: number, faststart: boolean): string | null =>
  previewBlocker(probe, faststart) ?? (bytes > draftLimits.videoBytes ? mib(bytes) + " is over " + mib(draftLimits.videoBytes) : null);

const keptConversions = 6;
/**
 * The converted copy of one source file. FFmpeg does not write the same bytes twice, so without this a
 * repeated put of the same file would be a new revision and a new upload each time. The copy is kept
 * under the source's sha256 and the preset; only the newest few stay.
 */
async function convertOnce({ path: source, label }: GivenFile, hdr: boolean, media: PreviewTools, cacheDir: string, signal: AbortSignal) {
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
      throw localFailure("TRANSCODE_FAILED", "FFmpeg could not convert " + label + " (" + errorMessage(error) + ").");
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

export type TranscodeMode = "auto" | "always" | "never";
export type Prepared = { bytes: Uint8Array<ArrayBuffer>; transcoded: boolean; checked: boolean; sourceBytes: number };
export async function prepareVideo(source: GivenFile, mode: TranscodeMode, media: PreviewTools | null, cacheDir: string, signal: AbortSignal): Promise<Prepared> {
  const { path: file, label } = source;
  const info = await stat(file).catch((error) => {
    throw badInput("FILE_UNREADABLE", label + ": " + errorMessage(error));
  });
  if (!info.isFile() || !info.size) throw badInput("FILE_UNREADABLE", label + " is not a readable file: " + file);
  const sourceBytes = info.size;
  const asIs = async (checked: boolean): Promise<Prepared> => {
    const bytes = await readGivenFile(source, draftLimits.videoBytes);
    if (!looksLikeMp4(bytes)) throw badInput("UNSUPPORTED_MEDIA", label + " is not an MP4 file.", { part: "video" });
    return { bytes, transcoded: false, checked, sourceBytes };
  };
  if (!media) {
    if (mode === "never") return asIs(false);
    throw localFailure("MEDIA_TOOLS_MISSING", "ffprobe and FFmpeg are not available, so the video cannot be checked or converted.");
  }
  let probe: VideoProbe;
  try {
    probe = await media.probe(file, signal);
  } catch (error) {
    signal.throwIfAborted();
    throw badInput("UNSUPPORTED_MEDIA", label + " could not be read as a video (" + errorMessage(error) + ").", { part: "video" });
  }
  if (!probe.video) throw badInput("UNSUPPORTED_MEDIA", label + " has no video stream.", { part: "video" });
  const blocker = uploadBlocker(probe, sourceBytes, probe.format.split(",").includes("mp4") && (await startsWithMoov(file)));
  if (mode !== "always" && !blocker) return asIs(true);
  if (mode === "never")
    throw badInput("UNSUPPORTED_MEDIA", label + " cannot be uploaded as it is: " + blocker + ".", { part: "video", convertible: true });
  const bytes = await convertOnce(source, isHdr(probe.video), media, cacheDir, signal);
  if (bytes.byteLength > draftLimits.videoBytes)
    throw badInput("TOO_LARGE", "The converted video is " + mib(bytes.byteLength) + "; the limit is " + mib(draftLimits.videoBytes) + ". Upload a shorter cut.", { part: "video" });
  return { bytes, transcoded: true, checked: true, sourceBytes };
}
