// What an agent can read next after a failed tool call, filled in from the input it sent.
import { z } from "zod";
import {
  errorKind,
  toolDefinitions,
  type IdKind,
  type NotFoundCode,
  type ReadCommand,
  type ToolFailure,
  type ToolName,
  type ToolRecord,
} from "../tools";
import { errorMessage } from "../../shared/lib/errors";
import type { ErrorDetails, Guidance } from "./outcome";
import { openApp } from "./status";
import { propertyFlag, shellArg, toolFlags } from "./tool-command";
import { idGuidanceFor } from "./tool-ids";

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

function idSource(tool: ToolName, field: string): Guidance | undefined {
  const { cli }: ToolRecord = toolDefinitions[tool];
  const kind = (cli?.ids as Record<string, IdKind> | undefined)?.[field];
  return kind && idGuidanceFor(kind);
}
/** Where to find a real id after the app found nothing under the one it got: by its kind, or in what a read lists. */
const missingIds: Record<NotFoundCode, IdKind | { read?: string; field: string }> = {
  CONTENT_NOT_FOUND: "content-card",
  PROJECT_MERGED: "content-card",
  EDIT_NOT_FOUND: { read: "list-project-edits", field: "[].id" },
  // Without `read` the list is in the state the tool already declares.
  PITCH_NOT_FOUND: { field: ".project.pitches[].id" },
  EDITOR_PROJECT_NOT_FOUND: "editor-project",
  RENDER_JOB_NOT_FOUND: "render-job",
  SLOWMO_JOB: "slowmo-job",
  JOB_NOT_FOUND: "download-job",
  COPY_NOT_FOUND: "download-copy",
  DELIVERY_NOT_FOUND: "delivery-job",
  NOT_FOUND: { read: "list-blog-comments", field: ".comments[].id" },
  SCHEDULE_NOT_FOUND: "schedule",
  PHOTOS_DAY_NOT_SAVED: { read: "photos-catalog", field: ".days[].localDate" },
  CANDIDATE_NOT_FOUND: { field: ".candidates[].sampleId" },
  YOUTUBE_SNAPSHOT: { read: "get-youtube-metrics", field: ".history[].id" },
};
function missingGuidance(code: NotFoundCode, tool: ToolName, input: Input): Guidance {
  const source = missingIds[code];
  if (typeof source === "string") return idGuidanceFor(source);
  const read = source.read ? `reels ${source.read}` : stateRead(tool, input);
  return read ? { next: [read], hint: `Use a value from .data${source.field}.` } : {};
}

/** The app refused or failed a write with an error that does not say how far it got. */
function unclassified(tool: ToolName, input: Input): Guidance {
  if (toolDefinitions[tool].readOnly) return {};
  const read = stateRead(tool, input);
  const { hint } = failureOf(tool);
  return {
    ...(read ? { next: [read] } : {}),
    hint: [
      "This error does not say whether part of the write was applied.",
      ...(read ? ["Check the state before repeating it."] : []),
      ...(hint ? [hint] : []),
    ].join(" "),
  };
}

/** The input passed this CLI's schema, so an app that does not know one of its fields is an older one. */
export function olderApp(error: unknown, input: Input): Guidance | undefined {
  const text = errorMessage(error);
  if (!/unrecognized[_ ]key/i.test(text) || !Object.keys(input).some((key) => text.includes(`"${key}"`))) return undefined;
  return { hint: "Rebuild and restart Reels Dashboard; the running app predates one of these options." };
}

/** What an agent can do next, filled in from the input it just sent. */
export function guidance(code: string, input: Input, tool: ToolName): Guidance {
  if (code === "APP_OFFLINE") return { next: ["reels status"], hint: openApp };
  if (code === "UNKNOWN_TOOL")
    return {
      hint: "Rebuild and restart Reels Dashboard; the running app predates this tool.",
    };
  // Setting the folder changes the card, so it is advice and not a next command.
  if (code === "OUTBOUND_NOT_CONFIGURED")
    return { hint: "Bind the project's folder once with reels set-project-outbound, then deliver." };
  switch (errorKind(code)) {
    case "stale":
      return staleGuidance(tool, input);
    case "not_found":
      return missingGuidance(code as NotFoundCode, tool, input);
    case undefined:
      return unclassified(tool, input);
    default:
      return {};
  }
}

export function idGuidance(name: ToolName, issues: readonly z.core.$ZodIssue[]) {
  for (const { path } of issues) {
    const source = idSource(name, path.join("."));
    if (source) return source;
  }
}
