import { execFile } from "node:child_process";
import { link, mkdtemp, rm, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { copyVerifiedFile } from "../../shared/node/copy-verified-file";
import { gifPlan } from "../../features/gif-convert";
import { errorMessage } from "../../shared/lib/errors";

export type MediaTools = {
  ffmpeg: string;
  ffprobe: string;
  signal: AbortSignal;
};
type Stream = gifPlan.ProbeStream & {
  codec_type: string;
  codec_name: string;
  color_space?: string;
  color_primaries?: string;
  duration?: string;
};
const run = promisify(execFile);
export const supported = /\.(jpe?g|png|mov|mp4|m4v)$/i;

async function probe(file: string, tools: MediaTools) {
  const photo = /\.(jpe?g|png)$/i.test(file);
  // JPEG orientation is frame side data. Don't decode any video frames to read headers.
  const fields = [
    "format=duration",
    "stream=codec_type,codec_name,width,height,color_transfer,color_space,color_primaries,avg_frame_rate,r_frame_rate,duration,pix_fmt",
    "stream_side_data=rotation,displaymatrix",
    ...(photo ? ["frame_side_data=rotation,displaymatrix"] : []),
  ];
  const { stdout } = await run(
    tools.ffprobe,
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-of",
      "json",
      "-show_entries",
      fields.join(":"),
      ...(photo ? ["-read_intervals", "%+#1"] : []),
      file,
    ],
    { signal: tools.signal },
  );
  const data: {
    streams: Stream[];
    frames?: gifPlan.ProbeStream[];
    format: { duration?: string };
  } = JSON.parse(stdout);
  const stream = data.streams.find((s) => s.codec_type === "video");
  if (!stream || (photo && !["mjpeg", "png"].includes(stream.codec_name)))
    throw new Error("Missing or invalid image/video stream.");
  const frame = data.frames?.[0];
  if (frame?.side_data_list?.some((side) => "rotation" in side))
    stream.side_data_list = frame.side_data_list;
  const duration = photo
    ? null
    : Number(stream.duration ?? data.format.duration);
  const info = gifPlan.sourceInfo(stream, duration ?? 1);
  if (info.rotation % 90)
    throw new Error("Only right-angle rotations are supported.");
  const metrics = {
    ...gifPlan.displaySize(info),
    fps: photo ? null : info.fps,
    durationSeconds: duration,
    bytes: (await stat(file)).size,
    codec: stream.codec_name,
    transfer: stream.color_transfer ?? null,
    audio: data.streams.some((s) => s.codec_type === "audio"),
  };
  return { info, metrics, photo, stream };
}

export function workSize(info: gifPlan.SourceInfo, photo: boolean) {
  const { width, height } = gifPlan.displaySize(info);
  const factor = Math.min(
    1,
    1920 / Math.max(width, height),
    photo ? 1 : 1080 / Math.min(width, height),
  );
  const resize = factor < 1 || (!photo && (info.fps > 30 || info.hdr));
  const pixels = (n: number) =>
    photo
      ? Math.max(1, Math.round(n * factor))
      : Math.max(2, Math.floor((n * factor) / 2) * 2);
  return resize ? { width: pixels(width), height: pixels(height) } : null;
}

export function encodeArgs(
  source: string,
  target: string,
  input: { info: gifPlan.SourceInfo; photo: boolean },
  size: gifPlan.FrameSize,
  route: gifPlan.Route,
) {
  const { info, photo } = input;
  const gpu = route === "videotoolbox";
  const scale = `scale=${size.width}:${size.height}:flags=lanczos`;
  const filters = [
    ...(!photo && info.fps > 30 ? ["fps=30"] : []),
    ...(gpu
      ? gifPlan.videoToolboxFilters(info, size)
      : [scale, ...(!photo && info.hdr ? gifPlan.cpuToneMap : [])]),
    ...(!photo && !gpu ? ["format=yuv420p"] : []),
    "setsar=1",
  ];
  const video = [
    "-map",
    "0:a:0?",
    ...(gpu
      ? [
          "-c:v",
          "h264_videotoolbox",
          "-allow_sw",
          "0",
          "-profile:v",
          "high",
          "-b:v",
          "6M",
        ]
      : [
          "-c:v",
          "libx264",
          "-crf",
          "23",
          ...(info.hdr
            ? [
                "-color_primaries",
                "bt709",
                "-color_trc",
                "bt709",
                "-colorspace",
                "bt709",
              ]
            : []),
        ]),
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
  ];
  return [
    "-v",
    "error",
    "-nostdin",
    "-n",
    "-protocol_whitelist",
    "file",
    ...(gpu
      ? [
          "-hwaccel",
          "videotoolbox",
          "-hwaccel_output_format",
          "videotoolbox_vld",
          "-noautorotate",
        ]
      : []),
    "-i",
    source,
    "-map",
    "0:v:0",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-vf",
    filters.join(","),
    ...(photo
      ? [
          "-frames:v",
          "1",
          "-update",
          "1",
          ...(/\.png$/i.test(source) ? [] : ["-q:v", "3"]),
        ]
      : video),
    target,
  ];
}

export async function workFile(
  source: string,
  destination: string,
  tools: MediaTools,
) {
  const started = Date.now();
  const output = path.join(destination, path.basename(source));
  const before = await stat(source);
  const input = await probe(source, tools);
  const { info, metrics, photo } = input;
  const size = workSize(info, photo);
  const base = {
    source,
    path: output,
    original: metrics,
    hdrToSDR: !photo && info.hdr,
  };
  if (!size) {
    await copyVerifiedFile(source, output, before);
    return {
      ...base,
      work: metrics,
      accel: "copy",
      elapsedMs: Date.now() - started,
    };
  }
  const scratch = await mkdtemp(path.join(destination, ".work-"));
  const temp = path.join(scratch, path.basename(source));
  async function encode(route: gifPlan.Route, dimensions: gifPlan.FrameSize) {
    await run(
      tools.ffmpeg,
      encodeArgs(source, temp, input, dimensions, route),
      { signal: tools.signal },
    );
    const { metrics: work, stream, info: result } = await probe(temp, tools);
    if (
      work.width !== dimensions.width ||
      work.height !== dimensions.height ||
      result.rotation ||
      result.mirrored
    )
      throw new Error("Unexpected work copy dimensions or orientation.");
    if (!photo) {
      if (
        work.audio !== metrics.audio ||
        work.codec !== "h264" ||
        result.fps > 30.01 ||
        (info.fps > 30 && Math.abs(result.fps - 30) > 0.01) ||
        Math.abs(result.duration - info.duration) > 0.1
      )
        throw new Error("Unexpected audio, codec, frame rate or duration.");
      if (
        info.hdr &&
        [
          stream.color_space,
          stream.color_primaries,
          stream.color_transfer,
        ].some((tag) => tag !== "bt709")
      )
        throw new Error("Missing SDR BT.709 output.");
    }
    return work;
  }
  let accel: gifPlan.Route = "cpu";
  let fallback: string | undefined;
  let work;
  try {
    if (!photo && gifPlan.gpuSupported(info)) {
      try {
        work = await encode("videotoolbox", size);
        accel = "videotoolbox";
      } catch (error) {
        tools.signal.throwIfAborted();
        fallback =
          errorMessage(error).trim().split("\n").at(-1)?.replace(/^Command failed: .*/, "VideoToolbox failed") ||
          "VideoToolbox failed";
        await rm(temp, { force: true });
      }
    }
    work ??= await encode("cpu", size);
    const after = await stat(source);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs)
      throw new Error("Source changed during conversion.");
    await link(temp, output);
    return { ...base, work, accel, fallback, elapsedMs: Date.now() - started };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
