import { z } from "zod";
import { localPathSchema } from "../content/local-resources";
import { dashboardRevision } from "../content/production-project";

export const coverPreferencesSchema = z.strictObject({
  signature: z.string().regex(/^@?[A-Za-z0-9_.]{1,30}(?: 🌹)?$/)
    .describe("Account name, with or without @ and a rose at the end: @your_account 🌹"),
});
export const defaultCoverPreferences = { signature: "@your_account 🌹" };
export type CoverPreferences = z.infer<typeof coverPreferencesSchema>;
export interface CoverPreferencesBridge {
  get(): Promise<CoverPreferences>;
  set(input: CoverPreferences): Promise<CoverPreferences>;
}
export const clipUploadInput = z.strictObject({
  projectId: z.string().min(1).max(160),
  expectedUpdatedAt: dashboardRevision,
  videoPath: localPathSchema.optional().describe("Registered video to copy. Needed when the card has several candidates."),
  coverPath: localPathSchema.optional().describe("Registered cover to copy. Needed when the card has several candidates."),
  description: z
    .string()
    .min(1)
    .max(20000)
    .refine((v) => !!v.trim() && !v.includes("\0"))
    .describe("Post text, written to the bundle exactly as given."),
});
export type ClipUploadInput = z.infer<typeof clipUploadInput>;
export interface UploadFile {
  path: string;
  bytes: number;
  sha256: string;
}
export interface ClipUploadResult {
  projectId: string;
  createdAt: string;
  directory: string;
  files: { video: UploadFile; cover: UploadFile; description: UploadFile };
  receipt: UploadFile;
  sources: { video: string; cover: string };
  cleanup: "temporary-manual-or-os";
}
export interface ClipUploadBridge {
  create(input: ClipUploadInput): Promise<ClipUploadResult>;
}
