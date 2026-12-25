/** JSON adapter of the editor engine: probe, proxy, preview, cover, render, card-frames, face-mosaic. */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Img } from "./pil";
import { floorDiv, pyRound } from "./py";
import { renderBatch } from "./cards";
import { coverBackground, coverRecord, renderFollowCover } from "./covers";
import { capture, isStill, probeVideo, videotoolboxArgs, withTemporary } from "./media";
import { renderMosaic } from "./mosaic";
import { runThumbnail, thumbnailDefaults, type ThumbnailArgs } from "./thumbnail";
import { runVideo, videoDefaults, type VideoArgs } from "./video";

const emit = (value: unknown) => process.stdout.write(JSON.stringify(value) + "\n");
const styleFile = (output: string) => output.slice(0, output.length - path.extname(output).length) + ".style.json";

/** Video metadata, or still-image dimensions for a cover original. */
export async function probe(source: string) {
  if (isStill(source)) {
    const image = await Img.open(source);
    return { duration: null, width: image.width, height: image.height, hdr: false, hasAudio: false, colorTransfer: null,
      pixelFormat: null, colorPrimaries: null, colorSpace: null };
  }
  const { stream, size: [width, height], duration } = probeVideo(source);
  if (duration === null || !Number.isFinite(duration) || duration <= 0) throw new Error("A finite-duration video is required");
  const audio = JSON.parse(capture("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "json", source]));
  return { duration, width, height, hdr: ["arib-std-b67", "smpte2084"].includes(stream.color_transfer),
    hasAudio: Boolean(audio.streams?.length), colorTransfer: stream.color_transfer ?? null, pixelFormat: stream.pix_fmt ?? null,
    colorPrimaries: stream.color_primaries ?? null, colorSpace: stream.color_space ?? null };
}
export function sourcePath(value: unknown): string {
  if (typeof value !== "string" || !value || value.includes("\0")) throw new Error("sourcePath must name a video file");
  const source = realpathSync(value);
  if (!statSync(source).isFile()) throw new Error("Source must be a regular file");
  return source;
}
const resolved = (file: string) => (existsSync(file) ? realpathSync(file) : path.join(existsSync(path.dirname(file)) ? realpathSync(path.dirname(file)) : path.resolve(path.dirname(file)), path.basename(file)));
export function outputPath(value: string, ...sources: Array<string | null>): string {
  const output = resolved(value);
  for (const source of sources) if (source !== null && output === source) throw new Error("Output must not overwrite the source");
  if (!existsSync(path.dirname(output)) || !statSync(path.dirname(output)).isDirectory()) throw new Error("Output directory does not exist");
  return output;
}
function number(value: unknown, name: string, minimum = 0, maximum = 1): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum)
    throw new Error(name + " must be between " + minimum + " and " + maximum);
  return value;
}
const offset = (settings: any, key: string) => (key in settings ? number(settings[key], key, -1, 1) : 0);

export function videoArguments(request: any, output: string): VideoArgs {
  const place = request.place;
  if (typeof place.name !== "string" || !place.name.trim()) throw new Error("A place name is required");
  const material = place.material;
  if (!["none", "tape", "rectangle"].includes(material)) throw new Error("Unsupported description material");
  const banner = material !== "none";
  const args: VideoArgs = { ...videoDefaults(), input: sourcePath(request.sourcePath), place: place.name, output,
    template: banner ? "shimbashi-pin-banner" : "shimbashi-pin-only", size: number(place.size, "place.size", 0.001, 0.2) };
  if (typeof place.useDefaultPosition !== "boolean") throw new Error("place.useDefaultPosition must be a boolean");
  if (!place.useDefaultPosition) { args.place_x = number(place.x, "place.x"); args.place_y = number(place.y, "place.y"); }
  args.place_offset_x = offset(place, "offsetX");
  args.place_offset_y = offset(place, "offsetY");
  if (banner) {
    if (typeof place.description !== "string" || !place.description.trim()) throw new Error("A tape or rectangle requires a one-line description");
    args.description = place.description;
    args.banner_material = material;
  }
  if (typeof place.persistent !== "boolean") throw new Error("place.persistent must be a boolean");
  const showDuring = place.showDuring ?? "";
  if (showDuring && (banner || !place.persistent)) {
    args.show_during = showDuring;
    if (banner && place.persistent) args.persistent_pin = true;
  }
  const captions = request.captions;
  if (!Array.isArray(captions.items)) throw new Error("captions.items must be a list");
  if (captions.items.length)
    args.captions = { font_size_ratio: captions.fontSizeRatio, y: captions.y,
      captions: captions.items.map((item: any) => ({ start: item.start, end: item.end, text: item.text })) };
  return args;
}
export function coverArguments(request: any, output: string, background: string | null = null): ThumbnailArgs {
  const cover = request.cover;
  if (!["rosy-auto", "rosy-large"].includes(cover.template)) throw new Error("Unsupported cover template");
  if (typeof cover.hook !== "string") throw new Error("cover.hook must be text");
  // A prepared background PNG keeps crop/adjustment out of the overlay renderer.
  const args: ThumbnailArgs = { ...thumbnailDefaults(), video: background ?? sourcePath(request.sourcePath), output,
    place: request.place.name, hook: cover.hook.replaceAll("\n", "|"), template: cover.template, t: number(cover.time, "cover.time", 0, 86400) };
  if ("coverSignature" in request) args.signature = request.coverSignature;
  if (typeof cover.useDefaultPosition !== "boolean") throw new Error("cover.useDefaultPosition must be a boolean");
  if (!cover.useDefaultPosition) {
    args.x = number(cover.x, "cover.x"); args.y = number(cover.y, "cover.y");
    args.place_x = number(cover.placeX, "cover.placeX"); args.place_y = number(cover.placeY, "cover.placeY");
  }
  args.hook_offset_x = offset(cover, "hookOffsetX"); args.hook_offset_y = offset(cover, "hookOffsetY");
  args.place_offset_x = offset(cover, "placeOffsetX"); args.place_offset_y = offset(cover, "placeOffsetY");
  if (cover.hookSize !== undefined && cover.hookSize !== null) {
    if (!Number.isInteger(cover.hookSize)) throw new Error("cover.hookSize must be an integer");
    args.hook_size = number(cover.hookSize, "cover.hookSize", 1, 185);
  }
  return args;
}
/** The optional separate cover original; the editing source is untouched. */
function coverSourcePath(request: any): string | null {
  const value = request.coverSourcePath;
  if (value === undefined || value === null) return null;
  const file = sourcePath(value), suffix = path.extname(file).toLowerCase();
  if (!isStill(file) && ![".mov", ".mp4", ".m4v"].includes(suffix)) throw new Error("표지 원본은 MOV·MP4 영상이나 PNG·JPG·WebP 이미지여야 합니다.");
  return file;
}
/** Restores real source provenance and records the applied cover values. */
function patchCoverManifest(request: any, file: string, size: [number, number], baseline: boolean) {
  let manifest: Record<string, any>;
  try { manifest = JSON.parse(readFileSync(file, "utf8")); } catch { return; }
  const applied = coverRecord(request, baseline);
  Object.assign(manifest, applied, { source: applied.cover_source.path, source_kind: applied.cover_source.kind,
    source_time: applied.cover_source.time, size: [...size], output_size: [...size] });
  writeFileSync(file, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

const PROXY_MAX_DIMENSION = 1080;
const PROXY_AUDIO = ["-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"];
// ffprobe display-matrix rotation -> transpose_vt direction matching FFmpeg's CPU autorotate.
const GPU_ROTATION: Record<number, string> = { 90: "transpose_vt=dir=cclock", 180: "transpose_vt=dir=reversal", 270: "transpose_vt=dir=clock" };
/** Same result as scale=limit:limit:force_original_aspect_ratio=decrease:force_divisible_by=2. */
export function proxySize(width: number, height: number, limit = PROXY_MAX_DIMENSION): [number, number] {
  const [w, h] = width >= height ? [limit, floorDiv(height * limit + floorDiv(width, 2), width)]
    : [floorDiv(width * limit + floorDiv(height, 2), height), limit];
  return [Math.max(2, floorDiv(w, 2) * 2), Math.max(2, floorDiv(h, 2) * 2)];
}
const modulo = (value: number, base: number) => ((value % base) + base) % base;
/** (rotation in degrees modulo 360, mirrored) from ffprobe stream metadata. */
export function displayRotation(stream: any): [number, boolean] {
  for (const item of stream.side_data_list ?? []) {
    if (!("rotation" in item)) continue;
    const values = String(item.displaymatrix ?? "").split(/\r\n|\r|\n/).filter((line) => line.includes(":"))
      .flatMap((line) => line.slice(line.indexOf(":") + 1).trim().split(/\s+/).filter(Boolean).map(Number));
    const mirrored = values.length >= 5 && values[0] * values[4] - values[1] * values[3] < 0;
    return [modulo(pyRound(Number(item.rotation)), 360), mirrored];
  }
  return [modulo(pyRound(Number(stream.tags?.rotate ?? 0)), 360), false];
}
/** VideoToolbox decode -> transpose_vt/scale_vt -> h264_videotoolbox, all on GPU frames.
 *
 * Frames stay videotoolbox_vld from decoder to encoder. A software -pix_fmt or an output -colorspace
 * option would make FFmpeg insert a CPU scaler that rejects hardware frames, so scale_vt itself does
 * the HDR -> BT.709 conversion and tags the frames. Null when the source cannot use this route.
 */
export function gpuProxyCommand(source: string, output: string, info: { width: number; height: number; hdr: boolean }, stream: any) {
  const [rotation, mirrored] = displayRotation(stream);
  if (mirrored || (rotation && !(rotation in GPU_ROTATION))) return null;
  const size = proxySize(info.width, info.height);
  const scale = "scale_vt=w=" + size[0] + ":h=" + size[1] + (info.hdr ? ":color_matrix=bt709:color_primaries=bt709:color_transfer=bt709" : "");
  const command = ["ffmpeg", "-y", "-v", "error", "-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld",
    "-noautorotate", "-i", source, "-map", "0:v:0", "-map", "0:a:0?", "-vf", (rotation ? [GPU_ROTATION[rotation], scale] : [scale]).join(","),
    "-c:v", "h264_videotoolbox", "-allow_sw", "0", "-profile:v", "high", "-b:v", "6M", ...PROXY_AUDIO, output];
  return { command, size };
}
export function cpuProxyCommand(source: string, output: string, info: { hdr: boolean }) {
  const filters = [...(info.hdr ? ["zscale=t=linear:npl=100", "format=gbrpf32le", "tonemap=tonemap=hable:desat=0", "zscale=p=bt709:t=bt709:m=bt709:r=tv"] : []),
    "scale=" + PROXY_MAX_DIMENSION + ":" + PROXY_MAX_DIMENSION + ":force_original_aspect_ratio=decrease:force_divisible_by=2", "format=yuv420p"];
  return ["ffmpeg", "-y", "-v", "error", "-i", source, "-map", "0:v:0", "-map", "0:a:0?", "-vf", filters.join(","),
    ...videotoolboxArgs(), "-b:v", "6M", ...PROXY_AUDIO, ...(info.hdr ? ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"] : []), output];
}
export interface ProxyDeps { probe: typeof probe; probeVideo: typeof probeVideo; exec: (command: string[]) => { status: number | null; stderr: string } }
const proxyDeps: ProxyDeps = { probe, probeVideo,
  exec: (command) => { const done = spawnSync(command[0], command.slice(1), { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] }); return { status: done.status, stderr: done.stderr ?? "" }; } };
/** Playback proxy: GPU (VideoToolbox) decode/scale/colour first, CPU decode/zscale fallback.
 *
 * Both routes encode with h264_videotoolbox -allow_sw 0; accel names the decode/filter route.
 */
export async function proxy(source: string, output: string, deps: ProxyDeps = proxyDeps) {
  const info = await deps.probe(source), { stream } = deps.probeVideo(source);
  const planned = gpuProxyCommand(source, output, info, stream);
  let reason: string | null = null;
  if (planned === null) reason = "mirrored or non-right-angle display matrix";
  else {
    const done = deps.exec(planned.command);
    if (done.status !== 0) {
      const lines = done.stderr.trim().split("\n").filter(Boolean);
      reason = lines.length ? lines[lines.length - 1] : "ffmpeg exited with " + done.status;
    } else {
      try {
        const result = deps.probeVideo(output);
        if (result.size[0] !== planned.size[0] || result.size[1] !== planned.size[1] || (info.hdr && result.stream.color_transfer !== "bt709"))
          reason = "unexpected output " + result.size[0] + "x" + result.size[1] + " transfer=" + result.stream.color_transfer;
      } catch (error) { reason = "unreadable output (" + (error as Error).message.split("\n")[0] + ")"; }
    }
  }
  if (reason === null) return { outputPath: output, hdrToSDR: info.hdr, accel: "videotoolbox" };
  process.stderr.write("Editor notice: GPU proxy unavailable (" + reason + "); using CPU decode and filters.\n");
  rmSync(output, { force: true });
  const fallback = deps.exec(cpuProxyCommand(source, output, info));
  if (fallback.status !== 0) throw new Error(fallback.stderr.trim().split("\n").pop() || "ffmpeg exited with " + fallback.status);
  return { outputPath: output, hdrToSDR: info.hdr, accel: "cpu" };
}

export async function main(argv: string[], runtime: string) {
  const [action, ...rest] = argv;
  const flags = rest.filter((value) => value.startsWith("--")), positional: string[] = [];
  let time: number | null = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--time") time = Number(rest[++i]);
    else if (rest[i].startsWith("--time=")) time = Number(rest[i].slice(7));
    else if (!rest[i].startsWith("--")) positional.push(rest[i]);
  }
  const need = (count: number) => { if (positional.length !== count) throw new Error("usage: reels-editor " + (action ?? "<action>") + " ..."); };
  const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  if (action === "--help" || action === "-h") {
    process.stdout.write("usage: reels-editor {face-mosaic,card-frames,probe,proxy,preview,cover,render} ...\n");
    return;
  }
  if (action === "face-mosaic") { need(2); return emit(await renderMosaic(json(positional[0]), positional[1], flags.includes("--preview"))); }
  if (action === "card-frames") { need(2); return emit(await renderBatch(json(positional[0]), positional[1])); }
  if (action === "probe") { need(1); return emit(await probe(sourcePath(positional[0]))); }
  if (action === "proxy") { need(2); const source = sourcePath(positional[0]); return emit(await proxy(source, outputPath(positional[1], source))); }
  if (!["preview", "cover", "render"].includes(action)) throw new Error("usage: reels-editor {face-mosaic,card-frames,probe,proxy,preview,cover,render} ...");
  need(2);
  if (action === "preview" && (time === null || Number.isNaN(time))) throw new Error("preview requires --time");
  const request = json(positional[0]);
  const source = sourcePath(request.sourcePath), cover = coverSourcePath(request);
  const output = outputPath(positional[1], source, cover), manifest = styleFile(output);
  const baseline = Boolean(request.coverBaseline);
  if (action === "cover") {
    if (request.cover.template === "rosy-follow") await renderFollowCover(request, output, baseline);
    else await withTemporary("reels-editor-", async (directory) => {
      const background = await coverBackground(request, baseline), prepared = path.join(directory, "cover-background.png");
      background.save(prepared);
      await runThumbnail(coverArguments(request, output, prepared));
      patchCoverManifest(request, manifest, background.size, baseline);
    });
  } else {
    const args = videoArguments(request, output), hardwareRenderer = path.join(runtime, "bin/reels-hardware-render");
    if (action === "preview") {
      // The preview guard requires a separate logical render output.
      const result = await withTemporary("reels-editor-", (directory) => runVideo({ ...args, output: path.join(directory, "unused.mp4"),
        dry_run: true, preview: output, preview_time: time }, { hardwareRenderer }));
      writeFileSync(manifest, JSON.stringify(result, null, 2) + "\n", "utf8");
    } else await runVideo(args, { hardwareRenderer,
      progress: (percent, seconds) => emit({ type: "progress", percent, outTimeSeconds: seconds }) });
  }
  emit({ outputPath: output, manifestPath: manifest, ...(action === "render" ? { type: "result" } : {}) });
}
