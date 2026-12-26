import { z } from "zod";
import { pageFields } from "../../shared/lib/page";
import {
  experienceFormSchema,
  experienceAnswerSchema,
  type ExperienceRecord,
} from "./experience";
export const formIdInput = z.strictObject({ formId: z.string().uuid() });
export const createFormInput = z.strictObject({
  formId: z.string().uuid().optional(),
  workspace: z.string().min(1).describe("Existing folder that holds the images and gets the answer files."),
  projectId: z.string().max(160).default(""),
  form: experienceFormSchema.describe("Title, introduction, facts and questions. Image paths are relative to workspace."),
  sourceFiles: z.array(z.string().min(1)).max(100).default([])
    .describe("Files in workspace the questions rest on. A change to one refuses the submission."),
});
export const listFormsInput = z.strictObject({
  projectId: z.string().max(160).optional(),
  ...pageFields,
});
const formRevision = z
  .number()
  .int()
  .nonnegative()
  .describe("revision returned by form_get; stale revisions are rejected.");
export const saveFormInput = z.strictObject({
  formId: z.string().uuid(),
  expectedRevision: formRevision,
  answers: z.array(experienceAnswerSchema).max(30)
    .describe("Every answer of the form: without fillMissing they replace the saved ones."),
  submit: z.boolean().default(false).describe("Submit the form. A submitted form takes no more answers."),
  fillMissing: z.boolean().optional().describe("Add these answers to a draft and keep the ones it has."),
});
export const formMediaInput = z.strictObject({
  formId: z.string().uuid(),
  questionId: z.string().min(1).describe("id of a question of the form."),
  imageIndex: z.number().int().min(0).max(3).describe("Which image of the question, from 0."),
});
export const applyFormInput = z.strictObject({
  formId: z.string().uuid(),
  expectedRevision: formRevision,
  summary: z.string().trim().min(1).max(10000).describe("What was done with the answers."),
  evidence: z.array(z.string().min(1)).min(1).max(100).describe("Files in the form's workspace that show it."),
});
export const openFormInput = z.strictObject({
  formId: z.string().uuid(),
  surface: z.enum(["link", "desktop"]).default("link")
    .describe("link returns the address only; desktop also opens the window in the app."),
});
export interface InputFormRecord extends ExperienceRecord {
  schemaVersion: 1;
  formId: string;
  workspace: string;
  projectId: string;
  registeredAt: string;
  workflowRunId?: string;
  creationHash?: string;
  submissionRevision?: number;
  applications: {
    at: string;
    submissionRevision: number;
    summary: string;
    evidence: Record<string, string>;
  }[];
}
export const inputFormActions = [
  "forms-list",
  "form-create",
  "form-get",
  "form-save",
  "form-media",
  "form-results",
  "form-apply",
  "form-open",
  "form-sync",
  "form-artifact",
  "form-wait",
] as const;
export type InputFormAction = (typeof inputFormActions)[number];

/** Stable machine output for either execution mode. Text is never normalized. */
export const formResultsSchema = z.strictObject({
  schemaVersion: z.literal(1),
  formId: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  submissionRevision: z.number().int().nonnegative().optional(),
  status: z.enum(["draft", "submitted"]),
  projectId: z.string(),
  workflowRunId: z.string().uuid().optional(),
  workspace: z.string(),
  title: z.string(),
  sourceFacts: experienceFormSchema.shape.facts,
  sourceHashes: z.record(z.string(), z.string()),
  responses: z.array(
    z.strictObject({
      questionId: z.string(),
      section: z.string(),
      prompt: z.string(),
      status: z.enum(["answered", "unknown", "omit", "unanswered"]),
      text: z.string(),
      images: experienceFormSchema.shape.questions.element.shape.images,
    }),
  ),
  exports: z.array(z.string()),
  applications: z.array(
    z.strictObject({
      at: z.string(),
      submissionRevision: z.number().int().nonnegative(),
      summary: z.string(),
      evidence: z.record(z.string(), z.string()),
    }),
  ),
});
export type InputFormResults = z.infer<typeof formResultsSchema>;
export const formArtifactInput = z.strictObject({
  formId: z.string().uuid(),
  path: z.string().min(1).max(1000).describe("A path the form lists in exports or in the evidence of an application."),
});
export const waitFormInput = z.strictObject({
  formId: z.string().uuid(),
  afterRevision: z.number().int().min(-1).describe("The revision you have; the call returns when the form is past it."),
  timeoutMs: z.number().int().min(0).max(60000).default(30000).describe("Give up waiting after this many milliseconds."),
});
