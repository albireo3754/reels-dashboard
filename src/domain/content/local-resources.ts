import { z } from "zod";
import {
  publicationChannels,
  publicationSchema,
  publicationStatuses,
  publicationsSchema,
} from "./publications";
import { dashboardRevision } from "./production-project";
import { projectDateBases, projectKinds, projectStages } from "./project";
import { absolutePathSchema } from "../../shared/lib/path-schema";

const channelAccounts = "instagram, naver-clip and blog are Rosy's accounts; youtube is Firyoon's.";

export const localPathSchema = absolutePathSchema();
export const localResourcesSchema = z
  .array(
    z.strictObject({
      role: z.enum([
        "footage",
        "final",
        "cover",
        "draft",
        "document",
        "folder",
      ]),
      path: localPathSchema,
      label: z.string().min(1).max(300),
    }),
  )
  .max(500);

/** A project's place in the user's own working order. */
export const projectPrioritySchema = z.number().int().min(1).max(999);

export const contentInputSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\p{L}\p{N}_.:-]+$/u),
  title: z.string().min(1).max(500),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dateBasis: z.enum(projectDateBases),
  stage: z.enum(projectStages),
  /** Omit to keep the stored kind (new entries are `content`). */
  kind: z.enum(projectKinds).optional(),
  /** The user's working order (1 first). Omit to keep the stored one, `null` to clear it. */
  priority: projectPrioritySchema.nullable().optional(),
  nextAction: z.string().max(2000),
  publicURL: z.string().max(2048),
  localNotes: z.string().max(4000),
  resources: localResourcesSchema,
  /** Omit to keep the stored channel state; pass a list to replace it. */
  publications: publicationsSchema.optional().describe(channelAccounts),
});
export type ContentInput = z.infer<typeof contentInputSchema>;

export const setPublicationSchema = z
  .strictObject({
    projectId: z.string().min(1).max(160),
    expectedUpdatedAt: dashboardRevision,
    channel: z.enum(publicationChannels).describe(`The one channel to record. ${channelAccounts}`),
    status: z.enum(["none", ...publicationStatuses])
      .describe("draft is saved on the channel but not public; none drops the channel from the card."),
    url: publicationSchema.shape.url.optional().describe("Link of the post."),
    publishedAt: publicationSchema.shape.publishedAt.describe("The day it went live. Only for published."),
    scheduledAt: publicationSchema.shape.scheduledAt.describe("The booked time with its UTC offset. Required for scheduled, and only for it."),
    format: publicationSchema.shape.format.describe("YouTube only. Omit to keep the stored one."),
  })
  .refine(
    (v) =>
      (v.status === "published" || !v.publishedAt) &&
      (v.status !== "none" || !v.url) &&
      (v.status === "scheduled") === Boolean(v.scheduledAt) &&
      (v.channel === "youtube" || !v.format),
    "게시일은 게시 완료에만, 예약 시각은 공개 예약에만(필수), 링크는 채널을 둘 때만, 본편·쇼츠 구분은 유튜브에만 넣을 수 있어요.",
  );
export type SetPublicationInput = z.infer<typeof setPublicationSchema>;
