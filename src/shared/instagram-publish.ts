import { z } from "zod";
import { isEditsCaption } from "./edits-final-share";

export const instagramPublishInput = z.strictObject({
  projectId: z.string().min(1).max(160).describe("Dashboard content card ID"),
  mode: z.enum(["status", "check", "now"]).default("status"),
  dryRun: z.boolean().optional().describe("Prepare the real share sheet for review. Never press Share, even with mode now."),
  editsProjectId: z.uuid().optional(),
  account: z.string().regex(/^@?[A-Za-z0-9._]{1,30}$/).optional(),
  caption: z.string().min(1).refine(isEditsCaption).optional().describe("Exact caption. Omit to use the card's linked caption."),
  coverPath: z.string().startsWith("/").regex(/\.(png|jpe?g)$/i).optional().describe("Absolute cover image path; omit for the first video frame."),
}).refine(v => (!v.dryRun && v.mode === "status") || Boolean(v.editsProjectId && v.account), {
  message: "check, now and dry-run require editsProjectId and account",
});
export type InstagramPublishInput = z.infer<typeof instagramPublishInput>;
