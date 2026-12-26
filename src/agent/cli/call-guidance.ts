// What an agent can read next after a failed tool call, filled in from the input it sent.
import { z } from "zod";
import {
  toolDefinitions,
  type IdKind,
  type ReadCommand,
  type ToolFailure,
  type ToolName,
  type ToolRecord,
} from "../tools";
import type { ErrorDetails, Guidance } from "./outcome";
import { openApp } from "./status";
import { propertyFlag, shellArg, toolFlags } from "./tool-command";

type Input = Record<string, any>;

const failureOf = (tool: ToolName): ToolFailure => (toolDefinitions[tool] as ToolRecord).failure ?? {};

/** A declared read with its id from the input, or undefined when the input does not carry that id. */
function filled({ command, by }: ReadCommand, input: Input) {
  if (by === undefined) return `reels ${command}`;
  const { from, flag } = typeof by === "string" ? { from: by, flag: propertyFlag(by) } : by;
  const value = from.split(".").reduce<any>((at, key) => at?.[key], input);
  return value === undefined ? undefined : `reels ${command} --${flag} ${shellArg(value)}`;
}

/** The read that shows what a call touched, when the tool declares one. */
export function stateRead(tool: ToolName, input: Input) {
  const { state, list } = failureOf(tool);
  return (state && filled(state, input)) ?? (list && `reels ${list}`);
}

/** After a refused revision: the read that returns the current one, and where it goes. */
function staleGuidance(tool: ToolName, input: Input): Guidance {
  const { revision } = failureOf(tool);
  const read = revision && filled(revision, input);
  if (read) {
    const flag = toolFlags(tool).find(({ property }) => /^expected|^indexRunId$/.test(property));
    return {
      next: [read],
      hint: `Use .data.${revision.field} as ${flag?.property ?? "the expected revision"}.`,
    };
  }
  const state = stateRead(tool, input);
  return state ? { next: [state] } : {};
}

/** How a call reads once it was sent and no answer came: a read can be repeated, a write has to be looked up. */
export function inFlight(tool: ToolName, input: Input): ErrorDetails {
  if (toolDefinitions[tool].readOnly) return { retry: "safe" };
  const read = stateRead(tool, input);
  const { hint } = failureOf(tool);
  return {
    retry: "inspect_first",
    writeOutcome: "unknown",
    ...(read ? { next: [read] } : {}),
    hint: [
      "The app may still apply this write.",
      ...(read ? ["Check its state before repeating it."] : []),
      ...(hint ? [hint] : []),
    ].join(" "),
  };
}

/** Where an id of each kind comes from: the read that lists them and the field to take. */
const idSources: Record<IdKind, Guidance> = {
  "editor-project": {
    next: ["reels list-projects"],
    hint: "This flag takes an editing project id: .data.editorProjects[].id, not a dashboard id.",
  },
  "content-card": {
    next: ["reels list-projects"],
    hint: "This flag takes a content card id: .data.dashboard.projects[].id, not an editing project id.",
  },
  "edits-project": {
    next: ["reels edits-clip-list"],
    hint: "This flag takes a project id of the Edits app: .data.project.id of the project open there. No id from list-projects works.",
  },
  "render-job": { next: ["reels status"], hint: "Use a render job id from .data.app.jobs[].id." },
  // The app lists no slow-motion jobs, so there is nothing to run.
  "slowmo-job": {
    hint: "Only the answer of start-slowmo has this id, and the app forgets it when it quits. If the job is gone, look for the file at its outputPath.",
  },
  "download-job": {
    next: ["reels get-app-state"],
    hint: "Use a jobId from .data.icloudDownloads.jobs.",
  },
  "download-copy": {
    next: ["reels get-app-state"],
    hint: "Use a copyId from .data.icloudDownloads.copies.",
  },
  "delivery-job": { next: ["reels get-app-state"], hint: "Use an id from .data.deliveries." },
  form: { next: ["reels forms-list"] },
  schedule: { next: ["reels get-schedules"] },
};
function idSource(tool: ToolName, field: string): Guidance | undefined {
  const { cli }: ToolRecord = toolDefinitions[tool];
  const kind = (cli?.ids as Record<string, IdKind> | undefined)?.[field];
  return kind && idSources[kind];
}
/** App errors for an id that names nothing, by the field that carried it. */
const missingIds: Record<string, string> = {
  RENDER_JOB_NOT_FOUND: "jobId",
  JOB_NOT_FOUND: "jobId",
  SLOWMO_JOB: "jobId",
  DELIVERY_NOT_FOUND: "jobId",
  COPY_NOT_FOUND: "copyId",
};

/** What an agent can do next, filled in from the input it just sent. */
export function guidance(code: string, input: Input, tool: ToolName): Guidance {
  if (code === "CONTEXT_REVISION_REQUIRED" || /^STALE_/.test(code))
    return staleGuidance(tool, input);
  const missing = missingIds[code];
  if (missing) return idSource(tool, missing) ?? {};
  if (code === "APP_OFFLINE") return { next: ["reels status"], hint: openApp };
  if (code === "UNKNOWN_TOOL")
    return {
      hint: "Rebuild and restart Reels Dashboard; the running app predates this tool.",
    };
  return {};
}

export function idGuidance(name: ToolName, issues: readonly z.core.$ZodIssue[]) {
  for (const { path } of issues) {
    const source = idSource(name, path.join("."));
    if (source) return source;
  }
}
