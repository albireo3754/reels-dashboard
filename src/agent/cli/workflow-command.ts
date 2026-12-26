// `reels workflow <action>`: a thin client of the running workflow server, for the actions its MCP tools have. The app
// runs that server, or `npm run start:server` does. What the actions do is in src/backend/workflow; here is only how
// they read from a shell.
import { z } from "zod";
import { defaultWorkflowUrl, workflowRequest, workflowServerUrl } from "../../backend/workflow/client";
import { runSummary } from "../../domain/workflow/run-list";
import type { WorkflowRun } from "../../domain/workflow/workflow";
import { pageOf } from "../../shared/lib/page";
import { agentWorkflowActions, type AgentWorkflowAction } from "../workflow/actions";
import { actionOf, commandUsage, type CommandRecord, type Options, type Scope, type Success, type Values } from "./command";
import { checkOutputPath, saveImage } from "./image-output";
import { CliError } from "./outcome";
import { maxCallSeconds } from "./status";
import { readJsonInput, type CliIO } from "./tool-command";
import { idGuidance, listRuns, readContext, unanswered, workflowFailure } from "./workflow-errors";

type WorkflowContext = { io: CliIO; scope: Pick<Scope, "signal" | "readOnly" | "inFlight"> };

const inputs = Object.fromEntries(agentWorkflowActions.map(([name, input]) => [name, input])) as unknown as Record<
  AgentWorkflowAction,
  z.ZodType<Record<string, unknown>>
>;

function serverUrl({ env }: CliIO) {
  const url = env.REELS_WORKFLOW_URL || defaultWorkflowUrl;
  try {
    workflowServerUrl(url);
    return url;
  } catch {
    throw new CliError("USAGE", `REELS_WORKFLOW_URL must be an address such as ${defaultWorkflowUrl}: ${url}`);
  }
}

/** Sends one action. The input is checked first, by the schema the server uses, so a mistake sends nothing. */
async function send({ io, scope }: WorkflowContext, action: AgentWorkflowAction, input: unknown): Promise<any> {
  const checked = inputs[action].safeParse(input);
  if (!checked.success) {
    const issues = checked.error.issues.map(({ path, message }) => ({ path, message }));
    const [{ path, message }] = issues;
    const what = /received undefined$/.test(message) ? "required" : message;
    const more = issues.length > 1 ? ` (+${issues.length - 1} more)` : "";
    throw new CliError("INVALID_INPUT", `${path.length ? `${path.join(".")}: ` : ""}${what}${more}`, {
      issues,
      usage: commandUsage(workflow, action),
      ...idGuidance[String(path[0])],
    });
  }
  const url = serverUrl(io);
  const request = { action, input: checked.data, readOnly: scope.readOnly === true, url };
  scope.inFlight = unanswered(request);
  try {
    // The input as it was given: the server fills in the defaults.
    return await workflowRequest(action, input, url, AbortSignal.any([scope.signal, AbortSignal.timeout(maxCallSeconds * 1000)]));
  } catch (error) {
    throw workflowFailure(error, request);
  }
}

/** An answer that is the whole run. Its definition and guide make it long; the context has what the next step needs. */
async function sendForRun(context: WorkflowContext, action: AgentWorkflowAction, input: unknown): Promise<Success> {
  const run: WorkflowRun = await send(context, action, input);
  return { data: run, smaller: readContext(run.runId) };
}

function count(value: string | undefined, flag: string, min: number) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!value.trim() || !Number.isInteger(number) || number < min) throw new CliError("USAGE", `${flag} must be a whole number from ${min}.`);
  return number;
}

const listedRuns = 50;
const listOptions = {
  "project-id": { type: "string", value: "card", summary: "Only the runs of this content card." },
  limit: { type: "string", value: "n", summary: `At most this many, the newest first. Default: ${listedRuns}.` },
  offset: { type: "string", value: "n", summary: "Runs to skip; nextOffset of the part before." },
  view: {
    type: "string",
    choices: ["summary", "full"],
    summary: "full: every field with the definition and guide, some 100,000 characters a run. Default: summary.",
  },
} as const satisfies Options;

async function list(context: WorkflowContext, values: Values<typeof listOptions>): Promise<Success> {
  const page = { limit: count(values.limit, "--limit", 1) ?? listedRuns, offset: count(values.offset, "--offset", 0) };
  const answer: { runs?: WorkflowRun[] } | null = await send(context, "list", {});
  if (!Array.isArray(answer?.runs)) throw new CliError("RESPONSE_INVALID", "The answer has no list of runs.");
  const card = values["project-id"];
  const { items, ...rest } = pageOf(answer.runs.filter(({ projectId }) => card === undefined || projectId === card), page);
  const full = values.view === "full";
  return { data: { ...rest, runs: full ? items : items.map(runSummary) }, ...(full ? { smaller: listRuns } : {}) };
}

const jsonOptions = {
  input: { type: "string", value: "json|-", summary: "The input as JSON; - reads stdin." },
  "input-file": { type: "string", value: "path", summary: "The input from a JSON file." },
} as const satisfies Options;
const jsonUsage = "(--input <json|-> | --input-file <path>)";

async function readInput(values: Values<typeof jsonOptions>, io: CliIO) {
  const { input, "input-file": inputFile } = values;
  if ((input === undefined) === (inputFile === undefined)) throw new CliError("USAGE", "Give the input once: with --input or with --input-file.");
  return readJsonInput({ input, inputFile }, io);
}

type FieldSchema = {
  type?: string;
  format?: string;
  enum?: string[];
  anyOf?: FieldSchema[];
  items?: FieldSchema;
  properties?: Record<string, FieldSchema>;
  required?: string[];
};
function fieldText({ type, format, enum: choices, anyOf, items, properties }: FieldSchema): string {
  if (anyOf) return [...new Set(anyOf.map(fieldText))].join(" or ");
  if (choices) return choices.join("|");
  if (items) return `list of ${fieldText(items)}`;
  return properties ? `{${Object.entries(properties).map(([name, value]) => `${name}: ${fieldText(value)}`).join(", ")}}` : (format ?? type ?? "any");
}
/** The fields of an action's JSON input, for its help page. */
function fieldNotes(action: AgentWorkflowAction) {
  const { properties = {}, required = [] } = z.toJSONSchema(inputs[action], { io: "input" }) as FieldSchema;
  return Object.entries(properties)
    .sort(([a], [b]) => Number(required.includes(b)) - Number(required.includes(a)))
    .map(([name, value]) => `  ${name}  (${fieldText(value)}, ${required.includes(name) ? "required" : "optional"})`);
}
/** What the actions with JSON input share. */
const takesJson = (action: AgentWorkflowAction, ...notes: string[]) => ({
  notes: [...notes, "Input fields:", ...fieldNotes(action)].join("\n"),
  usage: jsonUsage,
  options: jsonOptions,
});

const runId = [{ name: "runId", summary: "From .data.runs[] of reels workflow list." }] as const;
const jobId = [{ name: "jobId", summary: "From reels workflow execute, or runningJobId of reels workflow list." }] as const;
const sampleRun = "00000000-0000-4000-8000-000000000000";
const sampleTask = { runId: sampleRun, taskId: `${sampleRun}:1` };
const withInput = (action: AgentWorkflowAction, input: object) => `reels workflow ${action} --input '${JSON.stringify(input)}'`;

const action = actionOf<WorkflowContext>();
export const workflow: CommandRecord<WorkflowContext> = {
  name: "workflow",
  summary: "YAML production runs: find, read, create, submit.",
  needsApp: true,
  guide: "workflow",
  notes: `The app runs the workflow server; without the app, npm run start:server in the repository does. The same actions
are MCP tools: reels_workflow_<action>. Default address: ${defaultWorkflowUrl}. REELS_WORKFLOW_URL selects
another server; REELS_USER_DATA does not. Forms of input steps: reels tools --group forms.`,
  examples: ["reels workflow list --project-id content:sample", `reels workflow context ${sampleRun}`],
  context: ({ io, scope }) => ({ io, scope }),
  actions: {
    list: action({
      summary: "Saved runs, the newest first: title, card, workspace, status and step.",
      options: listOptions,
      readOnly: true,
      examples: ["reels workflow list --project-id content:sample"],
      run: list,
    }),
    context: action({
      summary: "The pending task of a run: instruction, inputs, outputs and the ids to submit with. Read this to resume.",
      positionals: runId,
      options: {},
      readOnly: true,
      examples: [`reels workflow context ${sampleRun}`],
      run: async (context, _values, [id]) => ({ data: await send(context, "context", { runId: id }) }),
    }),
    get: action({
      summary: "The whole run with its history, definition and guide. Often too long to read at once; context is short.",
      positionals: runId,
      options: {},
      readOnly: true,
      examples: [`reels workflow get ${sampleRun}`],
      run: (context, _values, [id]) => sendForRun(context, "get", { runId: id }),
    }),
    "validate-definition": action({
      summary: "Check a definition and guide without creating a run, and show which steps a new run would skip.",
      ...takesJson("validate-definition", "Name exactly one of definitionFile, builtinDefinition and sharedDefinition."),
      readOnly: true,
      examples: [withInput("validate-definition", { workspace: "/abs/content", sharedDefinition: "blog" })],
      run: async (context, values) => ({ data: await send(context, "validate-definition", await readInput(values, context.io)) }),
    }),
    create: action({
      summary: "Start a run for a content card. Look for an existing one with list first.",
      ...takesJson("create", "Name at most one of definitionFile, builtinDefinition and sharedDefinition."),
      readOnly: false,
      examples: ["reels workflow create --input-file /abs/content/run-input.json"],
      run: async (context, values) => sendForRun(context, "create", await readInput(values, context.io)),
    }),
    submit: action({
      summary: "Record the result of the pending task and move the run on.",
      ...takesJson("submit", "Evidence paths are relative to the workspace. done is for work, pass and revise for reviews, blocked and cancel for any step."),
      readOnly: false,
      examples: [withInput("submit", { ...sampleTask, outcome: "done", summary: "Facts collected.", evidence: ["facts.md"] })],
      run: async (context, values) => sendForRun(context, "submit", await readInput(values, context.io)),
    }),
    restart: action({
      summary: "Issue the pending task again after its inputs changed, or reopen a held run. The old task id stops working.",
      positionals: runId,
      options: {},
      readOnly: false,
      examples: [`reels workflow restart ${sampleRun}`],
      run: (context, _values, [id]) => sendForRun(context, "restart", { runId: id }),
    }),
    "followups-open": action({
      summary: "Go back from a draft or review to sort requests in the user's answers. Runs without a definition only.",
      ...takesJson("followups-open"),
      readOnly: false,
      examples: [withInput("followups-open", { runId: sampleRun, expectedTaskId: sampleTask.taskId })],
      run: async (context, values) => sendForRun(context, "followups-open", await readInput(values, context.io)),
    }),
    "recall-read": action({
      summary: "The long draft of a blog run and the author's recall note, with the note's revision and noteLength.",
      ...takesJson("recall-read"),
      readOnly: true,
      examples: [withInput("recall-read", sampleTask)],
      run: async (context, values) => ({ data: await send(context, "recall-read", await readInput(values, context.io)) }),
    }),
    "recall-append": action({
      summary: "Add what the author said to the recall note. Never submits the step.",
      ...takesJson("recall-append", "revision and noteLength come from recall-read. Repeating it with the same input adds the text only once."),
      readOnly: false,
      examples: ["reels workflow recall-append --input - < note.json"],
      run: async (context, values) => ({ data: await send(context, "recall-append", await readInput(values, context.io)) }),
    }),
    "experience-save": action({
      summary: "Save answers the user gave to the run's form, or submit them.",
      ...takesJson("experience-save", "Never invent an answer. expectedRevision is .data.experience.revision of get."),
      readOnly: false,
      examples: [
        withInput("experience-save", { ...sampleTask, expectedRevision: 0, answers: [{ questionId: "q1", status: "unknown", text: "" }] }),
      ],
      run: async (context, values) => sendForRun(context, "experience-save", await readInput(values, context.io)),
    }),
    "experience-media": action({
      summary: "Save one question image of the run's form as a file.",
      ...takesJson("experience-media"),
      usage: `${jsonUsage} --out <path>`,
      options: { ...jsonOptions, out: { type: "string", value: "path", required: true, summary: "New file for the image." } },
      readOnly: true,
      examples: [`${withInput("experience-media", { runId: sampleRun, questionId: "q1", imageIndex: 0 })} --out question.png`],
      run: async (context, { out, ...values }) => {
        const target = await checkOutputPath(out, context.io);
        const answer = await send(context, "experience-media", await readInput(values, context.io));
        return { data: await saveImage(answer, "dataUrl", target) };
      },
    }),
    execute: action({
      summary: "Let Codex work on the pending step in the background. Returns a job. Not for runs with a definition.",
      ...takesJson("execute", "Start it only when the user asked for it. Do not submit or restart while the job runs."),
      readOnly: false,
      effects: { openWorld: true },
      examples: [withInput("execute", sampleTask)],
      run: async (context, values) => ({ data: await send(context, "execute", await readInput(values, context.io)) }),
    }),
    job: action({
      summary: "The state of a Codex job: running, completed, failed, cancelled or interrupted.",
      positionals: jobId,
      options: {},
      readOnly: true,
      examples: [`reels workflow job ${sampleRun}`],
      run: async (context, _values, [id]) => ({ data: await send(context, "job", { jobId: id }) }),
    }),
    stop: action({
      summary: "Cancel a Codex job. The step stays pending.",
      positionals: jobId,
      options: {},
      readOnly: false,
      examples: [`reels workflow stop ${sampleRun}`],
      run: async (context, _values, [id]) => ({ data: await send(context, "stop", { jobId: id }) }),
    }),
    capabilities: action({
      summary: "Which server answers, its data folder, and whether Codex jobs use an API key or the saved login.",
      options: {},
      readOnly: true,
      examples: ["reels workflow capabilities"],
      run: async (context) => ({ data: await send(context, "capabilities", {}) }),
    }),
  } satisfies Record<AgentWorkflowAction, unknown>,
};
