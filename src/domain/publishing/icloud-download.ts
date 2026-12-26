import { z } from "zod";
import { absolutePathSchema } from "../../shared/lib/path-schema";

const drivePath = absolutePathSchema().refine(
  (value) =>
    !value.split("/").some((part) => part === "." || part === "..") &&
    !/[?*\[\]]/.test(value),
  "Use an explicit path without patterns or traversal.",
);
export const downloadStartInput = z.strictObject({
  paths: z.array(drivePath).min(1).max(100).describe("Absolute paths of the iCloud Drive files or folders."),
  recursive: z.boolean().default(false).describe("Include the subfolders of a folder."),
  localCopy: z
    .strictObject({ directory: drivePath.optional() })
    .optional()
    .describe("Also copy the files out of iCloud Drive, for analysis: {} for a folder of its own under Movies, or {directory}."),
});
export const downloadIdInput = z.strictObject({ jobId: z.uuid() });
export const downloadGetInput = downloadIdInput.extend({
  offset: z.number().int().nonnegative().default(0).describe("Files to skip."),
  limit: z.number().int().min(1).max(100).default(50).describe("At most this many files."),
});
export const downloadCleanupInput = z.strictObject({ copyId: z.uuid() });
export type DownloadStart = z.output<typeof downloadStartInput>;

export type DownloadJobState =
  | "preflighting"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled";

export interface DriveStatus {
  directory: boolean;
  package: boolean;
  ubiquitous: boolean;
  dataless: boolean;
  downloading: boolean;
  requested: boolean;
  currency: "current" | "stale" | "remote" | "unknown";
  downloadError?: string;
}
export interface DriveVolume {
  volume: string;
  local: boolean;
  ubiquitous: boolean;
  availableBytes: number | null;
}
export interface DriveProvider {
  inspect(file: string): Promise<DriveStatus>;
  request(
    file: string,
    identity: {
      dev: string;
      ino: string;
      size: string;
      parentDev: string;
      parentIno: string;
    },
  ): Promise<DriveStatus>;
  volume(existingPath: string): Promise<DriveVolume>;
}
export interface DownloadPort {
  start(input: DownloadStart): Promise<unknown>;
  get(input: z.output<typeof downloadGetInput>): unknown;
  cancel(jobId: string): Promise<unknown>;
  cleanup(copyId: string): Promise<unknown>;
  list(): Promise<unknown>;
}
