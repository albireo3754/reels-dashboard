import { z } from "zod";
import { localPathSchema } from "../../shared/local-resources";

export const outboundName = z
  .string()
  .min(1)
  .max(240)
  .refine(
    (name) =>
      !name.startsWith(".") &&
      !/[\\/\u0000]/.test(name) &&
      name !== "receipt.json",
    "Use a visible filename, not a path.",
  );
export const outboundFileSchema = z.strictObject({
  name: outboundName,
  role: z.enum(["final", "cover", "document"]),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const outboundSchema = z.strictObject({
  directory: localPathSchema,
  generation: z.number().int().nonnegative(),
  files: z.array(outboundFileSchema).max(99),
  updatedAt: z.string().datetime(),
  receiptPath: localPathSchema.optional(),
});
export type ProjectOutbound = z.infer<typeof outboundSchema>;
export type OutboundFile = z.infer<typeof outboundFileSchema>;
