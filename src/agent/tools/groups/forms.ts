import type { z } from "zod";
import {
  applyFormInput,
  createFormInput,
  formArtifactInput,
  formIdInput,
  formMediaInput,
  listFormsInput,
  openFormInput,
  saveFormInput,
  waitFormInput,
  type InputFormAction,
} from "../../../domain/workflow/input-forms";
import { requirePort } from "../api/ports";
import { defineTool, toolGroup, type ToolFailure, type ToolSpec } from "../model/tool";

const ids = { formId: "form" } as const;
const formState = { state: { command: "form-get", by: "formId" } } satisfies ToolFailure;
const formWrite = { ...formState, revision: { command: "form-get", by: "formId", field: "revision" } } satisfies ToolFailure;

/** A tool that the workflow server answers. `action` is its name there. */
const formTool = <Schema extends z.ZodType>({
  action,
  ...tool
}: Omit<ToolSpec<Schema>, "run"> & { action: InputFormAction }) => ({
  ...defineTool<Schema>({
    ...tool,
    run: (ports, input) => requirePort(ports, "forms").request(action, input),
  }),
  action,
});

/** Also served by the workflow MCP server and `npm run forms`, which send `action` to the workflow server themselves. */
export const sharedFormTools = {
  reels_form_wait: formTool({
    summary: "Wait up to 60 s for a form to change.",
    action: "form-wait",
    description:
      "Wait up to 60 seconds for this form revision to change. Returns change/timeout/closed and the saved form. Does not run models or resume a stopped Codex session.",
    input: waitFormInput,
    readOnly: true,
    cli: { ids },
  }),
  reels_form_artifact: formTool({
    summary: "Read one text result of a form.",
    action: "form-artifact",
    description:
      "Read a registered text result or answer export within this form workspace. Rejects changed application evidence or arbitrary paths.",
    input: formArtifactInput,
    readOnly: true,
    cli: { ids },
    failure: formState,
  }),
  reels_forms_list: formTool({
    summary: "Shared input forms with their answers.",
    action: "forms-list",
    description:
      "List shared input forms with their answers, newest first, optionally by project. limit and offset return a part and add total and nextOffset. No workflow required.",
    input: listFormsInput,
    readOnly: true,
    cli: { ids: { projectId: "content-card" }, smaller: [{ limit: 3 }, { limit: 1 }] },
  }),
  reels_form_create: formTool({
    summary: "Create an input form with photos.",
    action: "form-create",
    description:
      "Create a photo-backed input form without starting a workflow. Optional formId makes retries idempotent; never prefill invented user answers.",
    input: createFormInput,
    readOnly: false,
    cli: { ids: { formId: "form", projectId: "content-card" } },
    failure: { ...formState, list: "forms-list" },
  }),
  reels_form_get: formTool({
    summary: "One form with its answers and revision.",
    action: "form-get",
    description:
      "Read the same versioned form and answers used by the dashboard, including workflow binding and application history.",
    input: formIdInput,
    readOnly: true,
    cli: { ids, positional: "formId" },
  }),
  reels_form_save: formTool({
    summary: "Save or submit answers the user gave.",
    action: "form-save",
    description:
      "Save user-provided answers or submit them together. For a conversational intake draft, set fillMissing:true and submit:false; keep answered and omitted items intact; only resolve unknown with newly supplied user text. Use current expectedRevision. Never answer on the user’s behalf.",
    input: saveFormInput,
    readOnly: false,
    cli: { ids },
    failure: formWrite,
  }),
  reels_form_results: formTool({
    summary: "Submitted answers in question order.",
    action: "form-results",
    description:
      "Read structured responses in question order with original text, unknown/omit states, sources, exports and application results.",
    input: formIdInput,
    readOnly: true,
    cli: { ids, positional: "formId" },
  }),
  reels_form_media: formTool({
    summary: "Read one question image of a form.",
    action: "form-media",
    description: "Read one registered question image; not an arbitrary path reader.",
    input: formMediaInput,
    readOnly: true,
    cli: { ids },
    failure: formState,
    // Callers read `dataUrl` in the JSON body, so the image stays there.
    image: { field: "dataUrl", mcp: false },
  }),
  reels_form_apply: formTool({
    summary: "Record how the answers were used.",
    action: "form-apply",
    description:
      "Record how submitted answers were applied, with actual workspace evidence files. Does not change answers or claim publication.",
    input: applyFormInput,
    readOnly: false,
    cli: { ids },
    failure: formWrite,
  }),
  reels_form_open: formTool({
    summary: "The form's link, or open it in the app.",
    action: "form-open",
    description:
      "Return the shared UI URL, or explicitly open/focus a form window in the running Dashboard with surface=desktop.",
    input: openFormInput,
    readOnly: false,
    cli: { ids },
    failure: formState,
  }),
  reels_form_sync: formTool({
    summary: "Send a saved submission to its workflow.",
    action: "form-sync",
    description:
      "Idempotently connect a saved submission to its bound workflow after a delivery interruption. No effect on unbound forms.",
    input: formIdInput,
    readOnly: false,
    cli: { ids },
    failure: formState,
  }),
};

export const formsGroup = toolGroup({ summary: "Shared input forms: create, read, save, apply and open.", guide: "forms" }, {
  ...sharedFormTools,
  reels_open_input_form: defineTool({
    summary: "Open or focus a form window in the app.",
    description:
      "Open or focus the shared input form/result window in the Dashboard. Requires a form created by the common forms service; does not start a workflow or edit answers.",
    input: formIdInput,
    readOnly: false,
    cli: { ids },
    failure: formState,
    run: (ports, input) => requirePort(ports, "inputForms").open(input),
  }),
});
