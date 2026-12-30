// What `reels` shows an agent, as one document: help, the tool list, completion words, the answers to
// mistyped calls, and what each tool says after a failure. tests/fixtures/cli-surface.json keeps the
// current one, so a change to the surface shows up as a diff of that file.
//
// `npm run cli:surface` writes it and tests/unit/cli-surface.test.ts compares it. The CLI itself never
// imports this file. Nothing here reaches the app: the profile does not exist, and every listed call
// stops at its arguments or at the missing profile.
import { Readable } from "node:stream";
import { AgentCallError } from "../../middleware/agent/agent-socket";
import { toolDefinitions, type ToolName } from "../tools";
import { agentTopics } from "./agent-guide";
import { builtinCommands, builtinFor, builtins } from "./builtins";
import { guidance, inFlight } from "./call-guidance";
import { buildCompletionSpec } from "./completion";
import { agentFailure, failureDocument } from "./outcome";
import { run } from "./run";
import {
  propertyFlag,
  shellArg,
  toolFlags,
  toolNames,
  toolSchema,
  toolSlug,
  type CliIO,
} from "./tool-command";

/** The action words of a command, whose help is recorded one by one. */
const subcommands = (name: string) => (builtinFor(name)?.actions ?? []).map((action) => action.name);

/** Calls an agent plausibly gets wrong. None of them may get far enough to write or to send. */
const mistakes: readonly (readonly string[])[] = [
  // Command names
  [],
  ["nope"],
  ["photos"],
  ["render"],
  ["list-forms"],
  ["get-form"],
  ["edits-publish"],
  ["version"],
  ["-v"],
  // Help, lists and completion
  ["help", "nope"],
  ["help", "photos"],
  ["help", "agent", "editor"],
  ["help", "agent", "render"],
  ["help", "agent", "planning"],
  ["help", "agent", "transcription"],
  ["tools", "blog"],
  ["tools", "nope"],
  ["tools", "--grup", "render"],
  ["tools", "prepare-media"],
  ["tools", "--group", "editing"],
  ["status", "--plain"],
  ["completion"],
  ["completion", "powershell"],
  // Tool arguments
  ["call"],
  ["call", "nope"],
  ["call", "status"],
  ["call", "blog"],
  ["get-content"],
  ["get-content", "sample"],
  ["get-content", "--content-id", "sample"],
  ["get-content", "--id", "sample"],
  ["get-content", "sample", "--content-id", "sample"],
  ["get-content", "sample", "other"],
  ["get-content", "--projct-id", "sample"],
  ["get-content", "--input", "/abs/input.json"],
  ["set-publication", "sample"],
  ["get-project", "--project-id", "content:sample"],
  ["edits-open-project", "--project-id", "content:sample"],
  ["get-render-job", "--job-id", "sample"],
  ["get-render-job", "sample", "--wait=false"],
  ["get-schedule-runs", "--limt", "3"],
  ["set-schedule", "--id", "sample", "--enabled=false"],
  ["set-schedule", "--id", "sample", "--enabled", "false"],
  ["set-schedule", "--no-enabled"],
  ["set-schedule", "--id", "sample", "--no-enabled"],
  ["start-icloud-download", "--paths", "/abs/folder"],
  ["convert-gif", "--source-path", "/abs/in.mov", "--output-path", "/abs/out.gif", "--wait"],
  ["preview-frame", "--project-id", "sample", "--expected-updated-at", "sample", "--kind", "cover"],
  // Commands that work without the app
  ["autopilot", "nope"],
  ["autopilot", "tick", "--limit", "3"],
  ["autopilot", "tick", "--dry-run=true"],
  ["autopilot", "tick", "--no-dry-run"],
  ["autopilot", "run", "sample"],
  ["autopilot", "execute"],
  ["blog-outreach", "nope"],
  ["blog-outreach", "--db", "sample.sqlite"],
  ["briefing-draft", "nope"],
  ["briefing-draft", "put"],
  ["collect-instagram-insights", "--source", "nope"],
  ["prepare-media"],
  ["report", "--now", "today"],
  ["store"],
  ["store", "nope"],
  ["store", "migrate"],
  ["store", "link-run", "sample"],
  ["store", "link-run", "run", "card"],
  ["store", "relabel-run", "sample"],
  ["store", "relabel-run", "run", "blog"],
  ["warehouse"],
  ["warehouse", "nope"],
  ["warehouse", "schema"],
  ["warehouse", "status", "--limit", "3"],
  ["warehouse", "query", "SELECT 1", "--json"],
  ["warehouse", "search", "sample", "--chanel", "blog"],
  ["warehouse", "ingest-ref"],
  ["warehouse", "log-failure"],
  ["warehouse", "log-decision", "--reverts"],
  ["warehouse", "ingest-ref", "--file", "-"],
  ["work-copy"],
  // The workflow server, which is not there either
  ["workflow"],
  ["workflow", "nope"],
  ["workflow", "list"],
  ["workflow", "get", "sample"],
  ["workflow", "submit"],
  ["workflow", "submit", "result.json"],
  ["workflow", "submit", "--input", "{}"],
  ["workflow", "restart", "00000000-0000-4000-8000-000000000000"],
];

/** Nothing is at this path, so a call that passes its argument checks still finds no app and no data. */
const nowhere = "/nonexistent/reels";

/** Runs one command in this process and returns what it printed. */
async function call(argv: readonly string[]) {
  let stdout = "";
  const io: CliIO = {
    // A terminal: a command that wants piped input refuses instead of waiting for it.
    stdin: () => Object.assign(Readable.from([]), { isTTY: true }),
    stdout: (text) => (stdout += text),
    stderr: () => {},
    // Nothing listens at this port, so no call finds the workflow server of an installed app.
    env: { REELS_USER_DATA: nowhere, HOME: nowhere, PATH: "", REELS_WORKFLOW_URL: "http://127.0.0.1:2" },
    cwd: () => nowhere,
  };
  const exitCode = await run([...argv], io);
  return { exitCode, stdout };
}

/** The JSON document a command printed, or undefined when it printed text. */
function parsed(stdout: string): any {
  try {
    return JSON.parse(stdout);
  } catch {
    return undefined;
  }
}

/** One help page. `format` is set only when the page is not the JSON document every command promises. */
async function helpPage(argv: readonly string[]) {
  const { exitCode, stdout } = await call(argv);
  const document = parsed(stdout);
  const text: string = document ? (document.data?.help ?? stdout) : stdout;
  return {
    ...(exitCode === 0 ? {} : { exitCode }),
    ...(document ? {} : { format: "text" }),
    text: text.trimEnd().split("\n"),
  };
}
type HelpPage = Awaited<ReturnType<typeof helpPage>>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

async function help() {
  const pages: Record<string, HelpPage | string> = {
    "": await helpPage(["--help"]),
    "help exit-codes": await helpPage(["help", "exit-codes"]),
  };
  for (const name of [...builtinCommands, ...toolNames.map(toolSlug)]) {
    const page = await helpPage([name, "--help"]);
    pages[name] = page;
    for (const action of subcommands(name)) {
      const own = await helpPage([name, action, "--help"]);
      pages[`${name} ${action}`] = same(own, page) ? `same as ${name}` : own;
    }
    const { exitCode, stdout } = await call(["help", "--plain", name]);
    if (exitCode !== 0) pages[`help --plain ${name}`] = await helpPage(["help", "--plain", name]);
    else if (stdout.trimEnd() !== page.text.join("\n"))
      pages[`help --plain ${name}`] = { format: "text", text: stdout.trimEnd().split("\n") };
  }
  return pages;
}

async function tools() {
  const { data } = parsed((await call(["tools"])).stdout);
  const details: Record<string, unknown> = {};
  for (const { name, ...entry } of data.tools) {
    const { data: detail } = parsed((await call(["tools", name])).stdout);
    details[name] = { ...entry, example: detail.example, flags: detail.flags };
  }
  return { ...data, tools: details };
}

/** Without the version, which is not part of the surface. */
function completion() {
  const { first, groups, commands } = buildCompletionSpec("", builtins);
  return {
    first,
    groups,
    commands: Object.fromEntries(commands.map(({ names, ...words }) => [names.join(" "), words])),
  };
}

/** What a guess that was understood led to; the page itself is recorded once, under its own name. */
const led = (data?: { help?: string; topic?: string; group?: string }) =>
  data?.help ? "help" : data?.topic ? `topic ${data.topic}` : data?.group ? `group ${data.group}` : undefined;

async function wrongCalls() {
  const answers: Record<string, unknown> = {};
  for (const argv of mistakes) {
    const { exitCode, stdout } = await call(argv);
    const document = parsed(stdout);
    answers[["reels", ...argv].map(shellArg).join(" ")] =
      exitCode !== 0 && document ? document : { exitCode, answer: led(document?.data) ?? stdout.split("\n")[0] };
  }
  return answers;
}

type JsonSchema = { type?: unknown; properties?: Record<string, JsonSchema> };
const placeholder = (path: string[]) => path.map((key) => propertyFlag(key).replaceAll("-", "_").toUpperCase()).join("_");
/** Each field holds its own name in capitals, so a suggested command shows which field it was filled from. */
function namedInput({ type, properties }: JsonSchema, path: string[] = []): unknown {
  if (properties)
    return Object.fromEntries(
      Object.entries(properties).map(([key, value]) => [key, namedInput(value, [...path, key])]),
    );
  return type === "array" ? [placeholder(path)] : placeholder(path);
}

/** The code the app answers with when the input's revision is old, by what the revision belongs to. */
function staleCode(name: ToolName) {
  const slug = toolSlug(name);
  const flags = toolFlags(name);
  const has = (property: string) => flags.some((flag) => flag.property === property);
  if (slug === "sync-planning") return "STALE_PLANNING";
  if (slug === "import-video") return "STALE_PROJECT";
  if (slug.startsWith("photos-catalog-") || has("indexRunId")) return "STALE_INDEX_RUN";
  if (slug.endsWith("-analysis-selection")) return "STALE_SELECTION";
  if (slug.endsWith("-analysis")) return "STALE_ANALYSIS";
  if (slug.endsWith("-blog-comment")) return "STALE_COMMENT";
  if (has("formId")) return "STALE_FORM";
  if (has("expectedUpdatedAt"))
    return flags.some(({ property, format }) => property === "projectId" && format === "uuid")
      ? "STALE_PROJECT"
      : "STALE_DASHBOARD";
  return "STALE_INPUT";
}

/** The code the app answers with when the input names something that is not there, if it has one for this tool. */
function notFoundCode(name: ToolName) {
  const slug = toolSlug(name);
  const flags = toolFlags(name);
  const has = (property: string) => flags.some((flag) => flag.property === property);
  if (slug === "decide-pitch") return "PITCH_NOT_FOUND";
  if (slug === "link-project-edit") return "EDIT_NOT_FOUND";
  if (slug === "get-icloud-delivery") return "DELIVERY_NOT_FOUND";
  if (slug.endsWith("-analysis-selection")) return "CANDIDATE_NOT_FOUND";
  if (slug.endsWith("render-job") || slug === "cancel-render") return "RENDER_JOB_NOT_FOUND";
  if (slug.endsWith("-schedule") || slug.startsWith("get-schedule") || slug === "run-schedule-now")
    return "SCHEDULE_NOT_FOUND";
  if (slug.startsWith("edits-")) return has("clipId") ? "EDITS_CLIP_NOT_FOUND" : "EDITS_CONTROL_NOT_FOUND";
  if (has("copyId")) return "COPY_NOT_FOUND";
  if (has("jobId")) return slug.endsWith("slowmo-job") || slug === "cancel-slowmo" ? "SLOWMO_JOB" : "JOB_NOT_FOUND";
  if (flags.some(({ property, format }) => property === "projectId" && format === "uuid")) return "EDITOR_PROJECT_NOT_FOUND";
  if (slug.endsWith("-blog-comment")) return "NOT_FOUND";
  return has("projectId") || has("targetId") || has("content") ? "CONTENT_NOT_FOUND" : undefined;
}

/** What each tool says after an old revision, no answer in time, an id that names nothing, and an error in no list. */
function failures() {
  return Object.fromEntries(
    toolNames.map((name) => {
      const input = namedInput(toolSchema(name) as JsonSchema) as Record<string, unknown>;
      const { readOnly } = toolDefinitions[name];
      const answer = (error: Error) => {
        const failure = agentFailure(error, (code) => guidance(code, input, name));
        const { document } = failureDocument(failure, { tool: name, readOnly, inFlight: inFlight(name, input) });
        const { message: _, ...rest } = document.error;
        return rest;
      };
      const missing = notFoundCode(name);
      return [
        toolSlug(name),
        {
          stale: answer(new Error(`${staleCode(name)}: x`)),
          timeout: answer(new AgentCallError("REQUEST_TIMEOUT", "x", true)),
          ...(missing ? { notFound: answer(new Error(`${missing}: x`)) } : {}),
          unlisted: answer(new Error("x")),
        },
      ];
    }),
  );
}

/** The whole surface of this version. */
export async function cliSurface() {
  return {
    help: await help(),
    topics: agentTopics().map(({ id, title, summary }) => ({ id, title, summary })),
    tools: await tools(),
    completion: completion(),
    mistakes: await wrongCalls(),
    failures: failures(),
  };
}

const lineWidth = 120;
/** JSON with a value on one line where it fits, so a changed word is a changed line and little else. */
function format(value: unknown, indent = "", taken = 0): string {
  const line = JSON.stringify(value);
  if (value === null || typeof value !== "object" || indent.length + taken + line.length < lineWidth) return line;
  const inner = `${indent}  `;
  const [open, close, rows] = Array.isArray(value)
    ? ["[", "]", value.map((item) => inner + format(item, inner))]
    : [
        "{",
        "}",
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) => `${inner}${JSON.stringify(key)}: ${format(item, inner, key.length + 4)}`),
      ];
  return `${open}\n${rows.join(",\n")}\n${indent}${close}`;
}

/** The text of tests/fixtures/cli-surface.json. */
export const surfaceText = async () => `${format(await cliSurface())}\n`;
