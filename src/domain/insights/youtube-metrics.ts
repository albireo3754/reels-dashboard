import { z } from "zod";

/** Read-only YouTube Data API metadata for the connected channel. Analytics (retention) is not collected. */
export const youtubeVideoId = z.string().regex(/^[A-Za-z0-9_-]{11}$/);
/** Episodes to keep on screen even before they have an upload, e.g. {label:"EP05", videoId:null}. */
export const youtubeWatchInput = z
  .array(z.strictObject({ label: z.string().trim().min(1).max(40), videoId: youtubeVideoId.nullable() }))
  .max(50)
  .refine((v) => new Set(v.map((item) => item.label)).size === v.length, "labels must be unique");
export type YoutubeWatch = z.infer<typeof youtubeWatchInput>;

const count = z.number().int().nonnegative().nullable();
export const youtubeVideoSchema = z.strictObject({
  videoId: youtubeVideoId,
  title: z.string(),
  privacyStatus: z.enum(["public", "unlisted", "private"]),
  /** Null until the video is public. */
  publishedAt: z.string().datetime({ offset: true }).nullable(),
  durationSeconds: z.number().nonnegative().nullable(),
  /** Null means not provided; 0 is a measured zero. All null unless public. */
  viewCount: count,
  likeCount: count,
  commentCount: count,
});
export type YoutubeVideo = z.infer<typeof youtubeVideoSchema>;
export const youtubeSnapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().uuid(),
  collectedAt: z.string().datetime(),
  channelId: z.string(),
  channelTitle: z.string(),
  videos: z.array(youtubeVideoSchema).max(100),
});
export type YoutubeSnapshot = z.infer<typeof youtubeSnapshotSchema>;

export interface YoutubeMetricsState {
  connection: { channelTitle: string; tokenReady: boolean } | null;
  watch: YoutubeWatch;
  snapshot: YoutubeSnapshot | null;
  /** Newest first; every collection is kept so later values can be compared. */
  history: { id: string; collectedAt: string }[];
  busy: boolean;
  lastError: string | null;
}
export interface YoutubeMetricsBridge {
  get(input?: { snapshotId?: string }): Promise<YoutubeMetricsState>;
  /** Desktop only: asks for the authorized-user token file. Null when cancelled. */
  connect(): Promise<YoutubeMetricsState | null>;
  refresh(): Promise<YoutubeMetricsState>;
  setWatch(watch: YoutubeWatch): Promise<YoutubeMetricsState>;
}
export const emptyYoutubeState = (): YoutubeMetricsState => ({
  connection: null,
  watch: [],
  snapshot: null,
  history: [],
  busy: false,
  lastError: null,
});

export const youtubeGetInput = z.strictObject({
  snapshotId: z.string().uuid().optional().describe("An older record, by its id in history. Default: the latest."),
});

export type YoutubeRowStatus = "public" | "not_public" | "pending_upload" | "pending_check";
export const youtubeStatusLabels: Record<YoutubeRowStatus, string> = {
  public: "공개",
  not_public: "공개 전",
  pending_upload: "업로드 대기",
  pending_check: "확인 대기",
};
export interface YoutubeRow {
  label: string | null;
  videoId: string | null;
  status: YoutubeRowStatus;
  video: YoutubeVideo | null;
}

/** Watched episodes first (missing ones stay visible with empty values), then the other uploads. */
export function youtubeRows(state: Pick<YoutubeMetricsState, "watch" | "snapshot">): YoutubeRow[] {
  const videos = state.snapshot?.videos ?? [];
  const row = (label: string | null, videoId: string | null): YoutubeRow => {
    const video = videos.find((v) => v.videoId === videoId) ?? null;
    return {
      label,
      videoId,
      video,
      status: !videoId ? "pending_upload" : !video ? "pending_check" : video.privacyStatus === "public" ? "public" : "not_public",
    };
  };
  const watched = state.watch.map((item) => row(item.label, item.videoId));
  const known = new Set(watched.map((r) => r.videoId));
  return [...watched, ...videos.filter((v) => !known.has(v.videoId)).map((v) => row(null, v.videoId))];
}

/** ISO 8601 duration of the Data API (PT11M6S). Zero (still processing) is unknown. */
export function youtubeDuration(value: unknown): number | null {
  const match = typeof value === "string" ? /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value) : null;
  if (!match) return null;
  const [, d = 0, h = 0, m = 0, s = 0] = match;
  return Number(d) * 86400 + Number(h) * 3600 + Number(m) * 60 + Number(s) || null;
}
