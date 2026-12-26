import { z } from "zod";
import { absolutePathSchema } from "../../../shared/lib/path-schema";

/** Input fields that several tool groups share. `id` is an editing project or render job, not a dashboard card. */
export const id = z.string().uuid();
export const revision = z
  .string()
  .datetime()
  .describe("updatedAt returned by get_project; stale revisions are rejected.");
export const absolutePath = absolutePathSchema();
export const nativeID = z
  .string()
  .min(1)
  .max(500)
  .refine((v) => !v.includes("\0"));
