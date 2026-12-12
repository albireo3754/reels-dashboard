/** ffprobe/ffmpeg access, generated enable expressions and the hardware-only encoding policy. */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Img } from "./pil";
import { formatG } from "./py";

export const STILL_IMAGE_SUFFIXES = new Set([".png", ".jpg", ".jpeg", ".webp"]);
export const isStill = (file: string) => STILL_IMAGE_SUFFIXES.has(path.extname(file).toLowerCase());
const MAX_BUFFER = 64 * 1024 * 1024;
export const capture = (file: string, args: string[]) =>
  execFileSync(file, args, { encoding: "utf8", maxBuffer: MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] });
export const run = (file: string, args: string[]) => { execFileSync(file, args, { stdio: ["ignore", "ignore", "inherit"], maxBuffer: MAX_BUFFER }); };
export function withTemporary<T>(prefix: string, body: (directory: string) => T): T {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  let pending = false;
  try {
    const result = body(directory);
    if (result instanceof Promise) { pending = true; return result.finally(() => rmSync(directory, { recursive: true, force: true })) as T; }
    return result;
  } finally { if (!pending) rmSync(directory, { recursive: true, force: true }); }
}

export interface VideoProbe { stream: any; size: [number, number]; duration: number | null }
export function probeVideo(file: string): VideoProbe {
  const data = JSON.parse(capture("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "format=duration:stream=width,height,pix_fmt,color_space,color_transfer,color_primaries,color_range:stream_tags=rotate:stream_side_data",
    "-of", "json", file]));
  const stream = data.streams[0];
  let width: number = stream.width, height: number = stream.height;
  const side = (stream.side_data_list ?? []).find((item: any) => "rotation" in item);
  const rotation = side ? Number(side.rotation) : Math.trunc(Number(stream.tags?.rotate ?? 0));
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  const duration = data.format?.duration;
  return { stream, size: [width, height], duration: duration === undefined || duration === null ? null : Number(duration) };
}
export async function extractFrame(video: string, time: number): Promise<Img> {
  if (isStill(video)) return Img.open(video);
  return withTemporary("reels-frame-", async (directory) => {
    const frame = path.join(directory, "frame.png");
    run("ffmpeg", ["-y", "-v", "error", "-ss", String(time), "-i", video, "-frames:v", "1", frame]);
    if (!existsSync(frame)) throw new Error(formatG(time) + "초에서 프레임을 읽지 못했습니다. 영상 길이와 시점을 확인하세요");
    return Img.open(frame);
  });
}
export type Progress = (percent: number, seconds: number) => void;
/** Runs FFmpeg in the caller's process group and reports its machine progress. */
export function runFfmpegProgress(command: string[], duration: number, callback: Progress): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], ["-progress", "pipe:1", "-nostats", ...command.slice(1)], { stdio: ["ignore", "pipe", "inherit"] });
    createInterface({ input: child.stdout }).on("line", (line) => {
      const [key, value] = line.trim().split("=", 2);
      if (key !== "out_time_us" || !/^-?\d+$/.test(value ?? "")) return;
      const seconds = Number(value) / 1_000_000;
      callback(Math.min(99.9, Math.max(0, seconds / duration * 100)), seconds);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code) return reject(new Error("ffmpeg exited with " + code));
      callback(100, duration);
      resolve();
    });
  });
}

const NUMBER = String.raw`(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`;
export interface Interval { start: number; end: number | null; inclusive: boolean; rounded: boolean }
/** Parses only the enable expressions this engine emits. */
export function enableIntervals(expression: string | null): Interval[] | null {
  if (expression === null) return null;
  const cue = /^gte\(round\(t\*1000000\),(\d+)\)\*lt\(round\(t\*1000000\),(\d+)\)$/.exec(expression);
  if (cue) return [{ start: Number(cue[1]) / 1_000_000, end: Number(cue[2]) / 1_000_000, inclusive: false, rounded: true }];
  return expression.split(/(?<=\))\+/).map((clause) => {
    const interval = new RegExp("^between\\(t,(" + NUMBER + "),(" + NUMBER + ")\\)$").exec(clause);
    if (interval) return { start: Number(interval[1]), end: Number(interval[2]), inclusive: true, rounded: false };
    const ending = new RegExp("^gte\\(t,(" + NUMBER + ")\\)$").exec(clause);
    if (ending) return { start: Number(ending[1]), end: null, inclusive: true, rounded: false };
    throw new Error("Unsupported generated enable expression: " + expression);
  });
}
export function enableAt(expression: string | null, time: number): boolean {
  if (typeof time !== "number" || !Number.isFinite(time)) throw new Error("Preview time must be finite");
  const intervals = enableIntervals(expression);
  if (intervals === null) return true;
  return intervals.some((interval) => {
    const tick = interval.rounded ? Math.floor(time * 1_000_000 + 0.5) / 1_000_000 : time;
    return tick >= interval.start && (interval.end === null || (interval.inclusive ? tick <= interval.end : tick < interval.end));
  });
}
/** "0-3.8,15.9-end" to an FFmpeg enable expression. */
export function buildEnableExpression(spec: string): string {
  const clauses = spec.split(",").map((raw) => {
    const interval = raw.trim();
    if (!interval || interval.split("-").length !== 2) throw new Error("잘못된 노출 구간: " + JSON.stringify(raw));
    const [startText, endText] = interval.split("-").map((part) => part.trim());
    const start = startText === "" ? NaN : Number(startText);
    if (Number.isNaN(start)) throw new Error("잘못된 시작 시간: " + JSON.stringify(startText));
    if (!Number.isFinite(start) || start < 0) throw new Error("노출 시작 시간은 0 이상이어야 합니다");
    if (endText.toLowerCase() === "end") return "gte(t," + formatG(start) + ")";
    const end = endText === "" ? NaN : Number(endText);
    if (Number.isNaN(end)) throw new Error("잘못된 종료 시간: " + JSON.stringify(endText));
    if (!Number.isFinite(end) || end <= start) throw new Error("종료 시간은 시작 시간보다 커야 합니다: " + JSON.stringify(interval));
    return "between(t," + formatG(start) + "," + formatG(end) + ")";
  });
  return clauses.join("+");
}

export function videotoolboxArgs(hdr = false): string[] {
  return ["-c:v", hdr ? "hevc_videotoolbox" : "h264_videotoolbox", "-allow_sw", "0", "-profile:v", hdr ? "main10" : "high",
    "-pix_fmt", hdr ? "p010le" : "yuv420p", "-b:v", hdr ? "80M" : "20M", ...(hdr ? ["-tag:v", "hvc1"] : [])];
}
export const dolbyConfig = (stream: any) =>
  (stream.side_data_list ?? []).find((item: any) => item.side_data_type === "DOVI configuration record") ?? null;
const isProfile84 = (config: any) => config && config.dv_profile === 8 && config.dv_bl_signal_compatibility_id === 4;
/** Dolby Vision 8.4 export through the bundled Metal/VideoToolbox renderer. There is no CPU fallback. */
export async function renderDolbyHardware(binary: string, source: string, output: string, width: number, height: number,
  bitrate: number, layers: Array<[Img, string | null]>, duration: number, callback?: Progress, probe: typeof probeVideo = probeVideo) {
  const { stream } = probe(source);
  if (!isProfile84(dolbyConfig(stream)) || stream.color_transfer !== "arib-std-b67")
    throw new Error("Hardware Dolby Vision export supports Profile 8.4 HLG only. CPU fallback is disabled.");
  if (!existsSync(binary)) throw new Error("Bundled hardware renderer is missing. Rebuild the editor runtime; CPU fallback is disabled.");
  return withTemporary("reels-hardware-", async (root) => {
    const video = path.join(root, "video.mov");
    const recipe = { source: path.resolve(source), output: video, width, height, bitrate, layers: [] as any[] };
    layers.forEach(([image, enable], index) => {
      const png = path.join(root, "layer-" + index + ".png");
      image.save(png);
      recipe.layers.push({ path: png, intervals: enableIntervals(enable) });
    });
    const request = path.join(root, "request.json");
    writeFileSync(request, JSON.stringify(recipe), "utf8");
    const completed = await new Promise<any>((resolve, reject) => {
      const child = spawn(binary, [request], { stdio: ["ignore", "pipe", "inherit"] });
      let last: any = null;
      createInterface({ input: child.stdout }).on("line", (line) => {
        let event: any;
        try { event = JSON.parse(line); } catch { return; }
        if (callback) callback(Math.min(98, event.percent * 0.98), event.seconds);
        if (event.hardwareRequired) last = event;
      });
      child.on("error", reject);
      child.on("close", (code) => (code !== 0 || !last
        ? reject(new Error("Native hardware Dolby Vision encoding failed; no software fallback was attempted."))
        : resolve(last)));
    });
    const encoded = dolbyConfig(probeVideo(video).stream);
    if (!isProfile84(encoded) || !encoded.rpu_present_flag)
      throw new Error("Hardware encoder did not produce Dolby Vision 8.4 metadata. Output was not delivered.");
    run("ffmpeg", ["-v", "error", "-y", "-i", video, "-i", source, "-map", "0:v:0", "-map", "1:a:0?", "-c", "copy",
      "-tag:v", "hvc1", "-strict", "unofficial", "-movflags", "+faststart", output]);
    const final = probeVideo(output).stream, finalConfig = dolbyConfig(final);
    if (!isProfile84(finalConfig) || !finalConfig.rpu_present_flag || final.color_transfer !== "arib-std-b67"
      || final.color_primaries !== "bt2020" || !String(final.pix_fmt ?? "").includes("10")) {
      rmSync(output, { force: true });
      throw new Error("Muxed output lost Dolby Vision metadata; output removed.");
    }
    if (callback) callback(100, duration);
    return { encoder: "Apple VideoToolbox HEVC", hardwareRequired: true, softwareFallback: false, compositor: "Metal",
      dolbyVision: "8.4 regenerated", frames: completed.frames, targetBitrate: completed.targetBitrate };
  });
}
