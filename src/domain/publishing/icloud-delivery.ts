import { z } from "zod";
import { localPathSchema } from "../content/local-resources";
import { outboundName, type OutboundFile } from "../content/outbound";

export const icloudPathsSchema = z
  .array(localPathSchema)
  .min(1)
  .max(100)
  .refine(
    (paths) =>
      new Set(paths).size === paths.length &&
      JSON.stringify(paths).length <= 8192,
    "Select distinct paths within the native request size limit.",
  );
const deliveryRevision = z
  .string()
  .datetime()
  .describe("updatedAt from get_content; stale revisions are rejected.");
export const icloudStatusInput = z.strictObject({
  paths: icloudPathsSchema.describe("Absolute paths of delivered files to check."),
});
export const configureOutboundInput = z.strictObject({
  projectId: z.string().min(1).max(160),
  expectedUpdatedAt: deliveryRevision,
  directory: localPathSchema.describe("The iCloud Drive folder for every delivery of this card. It cannot be changed later."),
});
export const icloudDeliveryInput = z.strictObject({
  projectId: z.string().min(1).max(160),
  expectedUpdatedAt: deliveryRevision,
  files: z
    .array(
      z.strictObject({
        sourcePath: localPathSchema,
        name: outboundName,
        role: z.enum(["final", "cover", "document"]),
      }),
    )
    .min(1)
    .max(99)
    .refine(
      (files) =>
        new Set(files.map((f) => f.name.normalize("NFC").toLowerCase()))
          .size === files.length,
      "Output filenames collide.",
    )
    .describe("The complete set of files: where each is now, its name in the folder and its role."),
});
export type ICloudDeliveryInput = z.infer<typeof icloudDeliveryInput>;
export interface ICloudUploadStatus {
  checkedAt: string;
  state: "completed" | "pending" | "failed";
  files: Array<{
    path: string;
    isUbiquitous: boolean;
    isUploaded: boolean;
    isUploading: boolean;
    isCurrent: boolean;
    uploadErrorDescription?: string | null;
  }>;
}
export interface ICloudDeliveryJob {
  id: string;
  projectId: string;
  destination: string;
  state: "copying" | "uploading" | "completed" | "failed";
  createdAt: string;
  paths: string[];
  receiptPath?: string;
  files?: OutboundFile[];
  upload?: ICloudUploadStatus;
  error?: string;
}
export interface ICloudBridge {
  configure(input: z.infer<typeof configureOutboundInput>): Promise<unknown>;
  list(): Promise<ICloudDeliveryJob[]>;
  start(input: ICloudDeliveryInput): Promise<ICloudDeliveryJob>;
  get(jobId: string): Promise<ICloudDeliveryJob>;
  status(paths: string[]): Promise<ICloudUploadStatus>;
  readiness(
    input: import("./publish-readiness").PublishReadinessInput,
  ): Promise<import("./publish-readiness").PublishReadiness>;
}
