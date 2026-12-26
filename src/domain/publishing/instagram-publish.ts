import { z } from "zod";
import { isEditsCaption } from "./edits-final-share";

export const instagramPublishInput = z.strictObject({
  projectId: z.string().min(1).max(160).describe("Dashboard content card ID"),
  mode: z.enum(["status", "check", "now"]).default("status").describe("status reads the last receipt, check validates, now publishes."),
  dryRun: z.boolean().optional().describe("Prepare the real share sheet for review. Never press Share, even with mode now."),
  editsProjectId: z.uuid().optional(),
  account: z.string().regex(/^@?[A-Za-z0-9._]{1,30}$/).optional().describe("Instagram account the share window has to show. Required except for status."),
  caption: z.string().min(1).refine(isEditsCaption).optional().describe("Exact caption. Omit to use the card's linked caption."),
  resumeExportPath: z.string().startsWith("/").endsWith(".mp4").optional().describe("Dry-run only. Continue the open share sheet of the most recent matching Edits export."),
  coverPath: z.string().startsWith("/").regex(/\.(png|jpe?g)$/i).optional().describe("Absolute cover image path; omit for the first video frame."),
}).refine(v => (!v.dryRun && v.mode === "status") || Boolean(v.editsProjectId && v.account), {
  message: "check, now and dry-run require editsProjectId and account",
}).refine(v => !v.resumeExportPath || v.dryRun === true, { message: "resumeExportPath is for dry-run only" });
export type InstagramPublishInput = z.infer<typeof instagramPublishInput>;
