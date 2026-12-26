import { z } from "zod";
const projectId = z.string().min(1).max(160);
export const selectionQuery = z.strictObject({ projectId });
const expectedRevision = z.number().int().min(0)
  .describe("revision returned by get_analysis_selection; stale revisions are rejected.");
export const selectionExecute = z.strictObject({ projectId, expectedRevision });
export const selectionUpdate = z.strictObject({
  projectId, expectedRevision,
  candidate: z.strictObject({ sampleId: z.string(), usable: z.boolean(), reason: z.string().min(1).max(2000) }).optional()
    .describe("Whether one sample is usable, and why. Give one of candidate, representative and usage."),
  representative: z.strictObject({ groupId: z.string(), sampleId: z.string(), reason: z.string().min(1).max(2000) }).optional()
    .describe("The sample that stands for a group, and why."),
  usage: z.strictObject({ sampleId: z.string(), contentId: z.string().min(1), editId: z.string().optional(), used: z.boolean() }).optional()
    .describe("Whether a content card, or one of its edits, uses a sample."),
}).refine(v => Number(!!v.candidate) + Number(!!v.representative) + Number(!!v.usage) === 1);
export interface SelectionDocument {
  schemaVersion: 1; projectId: string; revision: number; analysisRevision?: number;
  candidates: { sampleId: string; usable: boolean; reason: string; human: boolean }[];
  groups: { id: string; sampleIds: string[]; representative: string; reason: string; human: boolean }[];
  usage: { sampleId: string; contentId: string; editId?: string; source?: "linked-edit" }[];
}
export interface SelectionPort { search(value: unknown): Promise<unknown>; execute(value: unknown): Promise<unknown>; update(value: unknown): Promise<unknown> }
