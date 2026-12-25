import { spawn } from "node:child_process";
import { open, stat } from "node:fs/promises";
import path from "node:path";
import { HDR_TRANSFERS, PREVIEW_MAX_LONG, PREVIEW_MAX_SHORT, previewOutputArgs } from "./preview-preset.mjs";

export type VideoProbe = {
  /** Container names as ffprobe reports them, e.g. "mov,mp4,m4a,3gp,3g2,mj2". */
  format: string;
  video: { codec: string; pixelFormat: string; width: number; height: number; rotation: number; transfer: string } | null;
  audioCodecs: string[];
};
/** ffprobe and FFmpeg, replaceable in tests. */
export type PreviewTools = {
  probe(file: string, signal: AbortSignal): Promise<VideoProbe>;
  /** Writes the h264-540-v1 derivative of source to target. */
  transcode(source: string, target: string, hdr: boolean, signal: AbortSignal): Promise<void>;
};

function tool(binary: string, args: string[], signal: AbortSignal, capture: boolean) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"], signal });
    let output = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve(output) : reject(new Error("exit " + code))));
  });
}

/** Runs these two programs, or null when either path is missing or not a file. */
export async function previewTools(ffmpeg: string | null, ffprobe: string | null): Promise<PreviewTools | null> {
  const usable = async (file: string): Promise<boolean> =>
    path.isAbsolute(file) && (await stat(file).then((info) => info.isFile(), () => false));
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

export const isHdr = (video: NonNullable<VideoProbe["video"]>) => HDR_TRANSFERS.includes(video.transfer);

/** Why a file does not already fit the h264-540-v1 preset, or null when it does. */
export function previewBlocker(probe: VideoProbe, faststart: boolean): string | null {
  const { video } = probe;
  if (!video) return "no video stream";
  if (!probe.format.split(",").includes("mp4")) return "not an MP4 file";
  if (video.codec !== "h264") return "video codec " + (video.codec || "unknown") + ", not h264";
  // yuvj420p is the same 8-bit 4:2:0 with full-range levels; browsers play both.
  if (video.pixelFormat !== "yuv420p" && video.pixelFormat !== "yuvj420p") return "pixel format " + (video.pixelFormat || "unknown") + ", not yuv420p";
  if (isHdr(video)) return "HDR video";
  const turned = Math.abs(video.rotation) % 180 === 90;
  const [width, height] = turned ? [video.height, video.width] : [video.width, video.height];
  const [long, short] = width >= height ? [width, height] : [height, width];
  if (long > PREVIEW_MAX_LONG || short > PREVIEW_MAX_SHORT) return width + "x" + height + " is larger than " + PREVIEW_MAX_SHORT + "x" + PREVIEW_MAX_LONG;
  if (probe.audioCodecs.some((codec) => codec !== "aac")) return "audio codec " + probe.audioCodecs.join(",") + ", not aac";
  if (!faststart) return "the index (moov) is at the end of the file";
  return null;
}
