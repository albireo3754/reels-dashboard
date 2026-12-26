import { AgentCallError } from "../../middleware/agent/agent-socket";
import { parseDataUrl } from "../../shared/lib/data-url";
import type { ErrorKind } from "../../shared/lib/error-kind";
import { errorMessage } from "../../shared/lib/errors";
import { errorKind } from "../tools";
import { editsErrorDetails, type TreeDiagnostics } from "../../domain/publishing/edits";

export type Retry =
  | "safe"
  | "fix_input"
  | "refresh_first"
  | "wait"
  | "inspect_first"
  | "no";
export type WriteOutcome = "not_applied" | "applied" | "unknown" | "none";
type Rule = { exitCode: number; retry: Retry; writeOutcome: WriteOutcome };

export const exitCodes = {
  ok: 0,
  internal: 1,
  usage: 2,
  appOffline: 3,
  toolError: 4,
  conflict: 5,
  busy: 6,
  uncertain: 7,
  jobFailed: 8,
  jobCancelled: 9,
  waitTimeout: 10,
  localIo: 11,
  hangup: 129,
  interrupted: 130,
  terminated: 143,
} as const;

/** `reels help exit-codes` prints this; docs/cli-usage.md has the full table. */
export const exitCodeMeanings = {
  ok: "Success, including offline status and a completed --wait.",
  internal: "CLI bug.",
  usage:
    "Refused: a bad command, flag, JSON or input, or an output file that already exists. Nothing changed.",
  appOffline: "The app, or the workflow server it runs, cannot be called; nothing was sent.",
  toolError:
    "Refused or failed for another reason; retry and writeOutcome say what that means.",
  conflict:
    "Out of step: an old revision (read again, then write with the new one), or saved data that does not match.",
  busy: "The app is busy: wait, then try again.",
  uncertain: "The outcome is unknown: inspect state before repeating a write.",
  jobFailed: "The job failed.",
  jobCancelled: "The job was cancelled.",
  waitTimeout:
    "Time limit reached. With a jobId the job is still running in the app.",
  localIo:
    "A local file or program failed: saving an image, a prepare-media copy, reading the saved data or the warehouse, FFmpeg or a credential (briefing-draft), writing stdout, or the missing bun or blog-outreach.js (blog-outreach).",
  hangup: "SIGHUP: stopped; the error says what happened to the work.",
  interrupted: "SIGINT: stopped; the error says what happened to the work.",
  terminated: "SIGTERM: stopped; the error says what happened to the work.",
} satisfies Record<keyof typeof exitCodes, string>;

const refused = (exitCode: number, retry: Retry): Rule => ({
  exitCode,
  retry,
  writeOutcome: "not_applied",
});
/** The only place where a kind becomes an exit code. */
const kindRules: Record<ErrorKind, Rule> = {
  invalid: refused(exitCodes.usage, "fix_input"),
  exists: refused(exitCodes.usage, "fix_input"),
  not_found: refused(exitCodes.toolError, "fix_input"),
  unavailable: refused(exitCodes.toolError, "no"),
  stale: refused(exitCodes.conflict, "refresh_first"),
  busy: refused(exitCodes.busy, "wait"),
  mismatch: refused(exitCodes.conflict, "inspect_first"),
  timeout: {
    exitCode: exitCodes.waitTimeout,
    retry: "inspect_first",
    writeOutcome: "unknown",
  },
  local_io: refused(exitCodes.localIo, "inspect_first"),
  uncertain: {
    exitCode: exitCodes.uncertain,
    retry: "inspect_first",
    writeOutcome: "unknown",
  },
};
/** A read that ended without an answer can simply run again. */
const forRead = (rule: Rule): Rule => ({
  ...rule,
  retry: rule.writeOutcome === "unknown" && rule.retry === "inspect_first" ? "safe" : rule.retry,
  writeOutcome: "none",
});
export const ruleOf = (kind: ErrorKind, readOnly?: boolean) =>
  readOnly ? forRead(kindRules[kind]) : kindRules[kind];

const usage = kindRules.invalid;
const offline: Rule = {
  exitCode: exitCodes.appOffline,
  retry: "safe",
  writeOutcome: "not_applied",
};
/** `--wait` saw the job end this way. */
const jobEnded = (exitCode: number): Rule => ({
  exitCode,
  retry: "no",
  writeOutcome: "applied",
});
/** Codes the CLI produces itself. A same-named code from the app goes through `appRule`. */
export const localRules: Record<string, Rule> = {
  INTERNAL: {
    exitCode: exitCodes.internal,
    retry: "no",
    writeOutcome: "unknown",
  },
  USAGE: usage,
  UNKNOWN_TOOL: usage,
  INVALID_JSON: usage,
  INVALID_INPUT: usage,
  WORKFLOW_OFFLINE: offline,
  JOB_FAILED: jobEnded(exitCodes.jobFailed),
  JOB_CANCELLED: jobEnded(exitCodes.jobCancelled),
  // Renders were first and keep their own names.
  RENDER_FAILED: jobEnded(exitCodes.jobFailed),
  RENDER_CANCELLED: jobEnded(exitCodes.jobCancelled),
  WAIT_TIMEOUT: {
    exitCode: exitCodes.waitTimeout,
    retry: "safe",
    writeOutcome: "applied",
  },
  OUTPUT_WRITE_FAILED: {
    exitCode: exitCodes.localIo,
    retry: "safe",
    writeOutcome: "none",
  },
  STORE_UNREADABLE: {
    exitCode: exitCodes.localIo,
    retry: "no",
    writeOutcome: "not_applied",
  },
  // reels blog-outreach: bun or the bundled records program is missing; nothing ran.
  BUN_NOT_FOUND: {
    exitCode: exitCodes.localIo,
    retry: "no",
    writeOutcome: "not_applied",
  },
  RUNNER_NOT_FOUND: {
    exitCode: exitCodes.localIo,
    retry: "no",
    writeOutcome: "not_applied",
  },
  PREPARE_FAILED: {
    exitCode: exitCodes.localIo,
    retry: "inspect_first",
    writeOutcome: "unknown",
  },
  // Each interruption states its own outcome; this is the cautious fallback.
  INTERRUPTED: {
    exitCode: exitCodes.interrupted,
    retry: "inspect_first",
    writeOutcome: "unknown",
  },
};

/** A code in no list: the app may have stopped halfway, so nothing here claims that it did not write. */
const unclassified: Rule = {
  exitCode: exitCodes.toolError,
  retry: "no",
  writeOutcome: "unknown",
};
function appRule(code: string): Rule {
  if (code === "APP_OFFLINE") return offline;
  const kind = errorKind(code);
  return kind ? kindRules[kind] : unclassified;
}

/** `next` holds commands an agent can run as they are; anything else goes in `hint`. */
export type Guidance = { next?: string[]; hint?: string };

export type ErrorDetails = Guidance & {
  phase?: string;
  detail?: string;
  attempted?: boolean;
  fallback?: "coordinate" | null;
  diagnostics?: TreeDiagnostics;
  before?: { diagnostics: TreeDiagnostics };
  after?: { diagnostics: TreeDiagnostics };
  axErrorCode?: number;
  axAPI?: string;
  axAttribute?: string;
  axRole?: string;
  axAttributeListed?: boolean;
  axAttributeListErrorCode?: number;
  outcome?: "unknown";
  exitCode?: number;
  retry?: Retry;
  writeOutcome?: WriteOutcome;
  reason?: string;
  issues?: { path: PropertyKey[]; message: string }[];
  usage?: string;
  didYouMean?: string[];
  jobId?: string;
  job?: unknown;
};

/** Every failure the CLI reports. `remote` marks a code that came through the socket. */
export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details: ErrorDetails = {},
    readonly remote = false,
  ) {
    super(message);
  }
}

const codePrefix = /^([A-Z][A-Z0-9_]+)(?::|$)/;
/** The Photos helper's codes look like any hyphenated word, so only a listed one counts. */
const helperPrefix = /^([a-z]+(?:-[a-z]+)+)(?::|$)/;
function prefixedCode(text: string) {
  const code = codePrefix.exec(text)?.[1];
  if (code) return code;
  const helper = helperPrefix.exec(text)?.[1];
  return helper && errorKind(helper) ? helper : undefined;
}

/** Classify what `callAgent` threw: `error.code`, then the message prefix, then `TOOL_ERROR`. */
export function agentFailure(
  error: unknown,
  guidance: (code: string) => Guidance,
) {
  const text = errorMessage(error);
  const unauthorized = text === "Unauthorized agent request";
  const explicit = (error as { code?: unknown } | null)?.code;
  const code = unauthorized
    ? "APP_OFFLINE"
    : typeof explicit === "string"
      ? explicit
      : (prefixedCode(text) ?? "TOOL_ERROR");
  const reason = unauthorized
    ? "unresponsive"
    : error instanceof AgentCallError
      ? error.reason
      : undefined;
  return new CliError(
    code,
    // The code has its own field, so the message does not repeat it.
    text.slice(prefixedCode(text)?.length ?? 0).replace(/^:\s*/, "") || text,
    {
      ...(reason ? { reason } : {}),
      ...guidance(code),
      ...editsErrorDetails((error as { details?: unknown })?.details),
    },
    true,
  );
}

export function failureDocument(
  error: CliError,
  scope: { tool?: string; readOnly?: boolean; inFlight?: Guidance },
) {
  const known = (!error.remote && localRules[error.code]) || appRule(error.code);
  const rule = scope.readOnly ? forRead(known) : known;
  const { exitCode, retry, writeOutcome, ...extra } = error.details;
  const code = exitCode ?? rule.exitCode;
  const outcome = scope.readOnly
    ? ("none" as const)
    : (writeOutcome ?? rule.writeOutcome);
  // A write with an unknown outcome says what to inspect, however it was cut off.
  const inspect =
    known.exitCode === exitCodes.uncertain && !scope.readOnly && !extra.next
      ? { next: scope.inFlight?.next, hint: scope.inFlight?.hint }
      : {};
  return {
    exitCode: code,
    document: {
      ok: false,
      ...(scope.tool ? { tool: scope.tool } : {}),
      error: {
        code: error.code,
        message: error.message,
        exitCode: code,
        // The app's own unlisted error leaves a write to look at; one of this CLI's commands says so itself.
        retry:
          retry ??
          (known === unclassified && error.remote && outcome === "unknown"
            ? ("inspect_first" as const)
            : rule.retry),
        writeOutcome: outcome,
        ...inspect,
        ...extra,
      },
    },
  };
}

/** One JSON line. A data URL never reaches stdout, whatever tool produced it. */
export function serialize(document: unknown) {
  let omitted = 0;
  const text = JSON.stringify(document, (_key, value: unknown) => {
    const url = parseDataUrl(value);
    if (!url) return value;
    omitted++;
    return {
      omitted: "data_url",
      mimeType: url.mimeType,
      bytes: Buffer.byteLength(url.data, "base64"),
    };
  });
  return { text, omitted };
}
