import { z } from "zod";

/**
 * Daily Photos sync: copies recent photos and videos into app storage and leaves one
 * report per run in `<userData>/photos-sync.json`. It never links a card, creates an
 * edit project or starts an analysis, and Photos originals are only read.
 */
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const photosSyncStatuses = [
  "running",
  "copied",
  "nothing-new",
  "permission-required",
  "disk-limit",
  "partial",
  "interrupted",
  "failed",
] as const;
export type PhotosSyncStatus = (typeof photosSyncStatuses)[number];
const count = z.number().int().min(0);

export const photosSyncVisitSchema = z.object({
  localDate,
  start: z.string().optional(),
  end: z.string().optional(),
  videos: count,
  photos: count,
  copied: count,
  failed: count,
  remaining: count,
  /** Cards that already used something of this visit when the sync ran. */
  cards: z.array(z.object({ id: z.string(), title: z.string() })),
});
export const photosSyncReportSchema = z.object({
  runId: z.string(),
  trigger: z.string(),
  status: z.enum(photosSyncStatuses),
  /** Machine code of what stopped the run, e.g. catalog-unreadable. */
  reason: z.string().optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  permission: z.string().optional(),
  /** Capture dates that were read, as unbroken ranges. */
  ranges: z.array(z.object({ from: localDate, to: localDate })).optional(),
  /** Counts are absent when Photos could not be read: unknown is not zero. */
  copied: z.object({ videos: count, photos: count, bytes: count }).optional(),
  skipped: z.object({ known: count, screenshots: count, excluded: count, missingCopy: count }).optional(),
  remaining: count.optional(),
  failedCount: count.optional(),
  failures: z.array(z.object({ assetId: z.string(), localDate, reason: z.string() })).optional(),
  unreadDates: z.array(localDate).optional(),
  visits: z.array(photosSyncVisitSchema).optional(),
});
export type PhotosSyncReport = z.infer<typeof photosSyncReportSchema>;
export type PhotosSyncVisit = z.infer<typeof photosSyncVisitSchema>;

export const photosSyncStateSchema = z.object({
  schemaVersion: z.literal(1),
  /** Every capture date up to this one was read with full access, except those in `retryDates`. */
  scannedThrough: localDate.optional(),
  /** Dates with failed, uncopied or unread material, or not read with full access yet; read again next time. */
  retryDates: z.array(localDate),
  /** Newest first. */
  reports: z.array(photosSyncReportSchema),
});
export type PhotosSyncState = z.infer<typeof photosSyncStateSchema>;
export const emptyPhotosSyncState = (): PhotosSyncState => ({ schemaVersion: 1, retryDates: [], reports: [] });
export const maxPhotosSyncReports = 60;

export const getPhotosSyncInput = z.strictObject({
  limit: z.number().int().min(1).max(maxPhotosSyncReports).default(5).describe("Reports to return, newest first."),
});
export type PhotosSyncView = Pick<PhotosSyncState, "scannedThrough" | "retryDates" | "reports">;
export interface PhotosSyncBridge {
  get(input?: { limit?: number }): Promise<PhotosSyncView>;
  onChanged?(callback: () => void): () => void;
}

export const photosSyncLabels: Record<PhotosSyncStatus, string> = {
  running: "복사 중",
  copied: "새로 복사함",
  "nothing-new": "새 항목 없음",
  "permission-required": "권한 필요",
  "disk-limit": "저장 공간 부족으로 멈춤",
  partial: "일부 실패",
  interrupted: "중단됨",
  failed: "실패",
};
export function formatPhotosBytes(bytes: number) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)}GB` : `${Math.round(bytes / 1e6)}MB`;
}
/** One line for the screen, the run record and the notification: counts only. */
export function photosSyncSummary(report: PhotosSyncReport) {
  const parts = [photosSyncLabels[report.status]];
  const { copied } = report;
  if (copied && copied.videos + copied.photos > 0)
    parts.push(`영상 ${copied.videos}개 · 사진 ${copied.photos}개 복사(${formatPhotosBytes(copied.bytes)})`);
  if (report.failedCount) parts.push(`실패 ${report.failedCount}개`);
  if (report.unreadDates?.length) parts.push(`읽지 못한 날 ${report.unreadDates.length}일`);
  if (report.remaining) parts.push(`남음 ${report.remaining}개`);
  return parts.join(" · ");
}
