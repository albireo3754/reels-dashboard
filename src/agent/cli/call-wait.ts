// Follow a job to its end for `--wait`. What a job's fields and states mean comes from the tool's record.
import { setTimeout as delay } from "node:timers/promises";
import { errorKind, type ToolName, type ToolWait } from "../tools";
import { callAgent } from "../../middleware/agent/agent-socket";
import type { CallScope } from "./call";
import { guidance } from "./call-guidance";
import { agentFailure, CliError } from "./outcome";
import { resolveTool, type CliIO } from "./tool-command";

const defaultPollMs = 1000;

type Job = Record<string, unknown> & { state: string };

/** A state that is not declared may be an end, so it is refused instead of waited on for ever. */
function asJob(value: unknown, { idField, states, name }: ToolWait) {
  const job = value as Partial<Job> | null;
  if (typeof job?.[idField] !== "string" || typeof job.state !== "string" || !Object.hasOwn(states, job.state))
    throw new CliError("RESPONSE_INVALID", `App response is not a ${name} job.`);
  return job as Job;
}

type WaitOptions = {
  wait: ToolWait;
  /** The call that answered with the job. Reading it again repeats its input, such as the page asked for. */
  tool: ToolName;
  input: Record<string, unknown>;
  root: string;
  io: CliIO;
  scope: CallScope;
  timeoutMs: number;
  waitLimitMs?: number;
  /** True when this command started the job, so later errors must not read as "not applied". */
  applied: boolean;
};

/** Follows a job to a terminal state. Never cancels it: the app owns the job. */
export async function waitForJob(value: unknown, options: WaitOptions) {
  const { wait, tool, input, root, io, scope, timeoutMs, waitLimitMs, applied } = options;
  const poll = resolveTool(wait.poll)!;
  let job = asJob(value, wait);
  const jobId = job[wait.idField] as string;
  const pollInput = tool === poll ? input : { jobId };
  const context = {
    jobId,
    next: [`reels ${wait.poll} --job-id ${jobId} --wait`],
    ...(applied ? { writeOutcome: "applied" as const } : {}),
  };
  const stopMessage = `Stopped waiting; the ${wait.name} keeps running in the app.`;
  const following = { ...context, job, retry: "safe" as const };
  scope.wait = { stopMessage, details: following };
  const limit = new AbortController();
  const stopped = AbortSignal.any([scope.signal, limit.signal]);
  const timer =
    waitLimitMs === undefined
      ? undefined
      : setTimeout(() => limit.abort(), waitLimitMs);
  /** `run` turns a signal into its own report, so only the wait limit is worded here. */
  const stopIfAsked = () => {
    if (limit.signal.aborted)
      throw new CliError("WAIT_TIMEOUT", stopMessage, { ...context, job });
    scope.signal.throwIfAborted();
  };
  let last = "";
  try {
    io.stderr(`reels: waiting for ${wait.name} job ${jobId}\n`);
    while (true) {
      const line = `${job.state} ${wait.progress(job)}`.trim();
      if (line !== last) io.stderr(`reels: ${jobId} ${line}\n`);
      last = line;
      if (wait.states[job.state] !== "running") break;
      await delay(io.pollMs ?? defaultPollMs, undefined, {
        signal: stopped,
      }).catch(() => {});
      stopIfAsked();
      try {
        job = asJob(
          await callAgent(root, poll, pollInput, { timeoutMs, signal: stopped }),
          wait,
        );
        following.job = job;
      } catch (error) {
        stopIfAsked();
        const failure =
          error instanceof CliError
            ? error
            : agentFailure(error, (code) => guidance(code, {}, poll));
        const { next } = failure.details;
        Object.assign(failure.details, context, { job });
        // The id was right when the wait began; no other input brings the job back.
        if (errorKind(failure.code) === "not_found")
          Object.assign(failure.details, { next, retry: "no" });
        throw failure;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  const outcome = wait.states[job.state];
  if (outcome === "done") return job;
  const hint = wait.hints?.[job.state];
  throw new CliError(
    `${wait.errorPrefix ?? "JOB"}_${outcome.toUpperCase()}`,
    (outcome === "failed" && jobError(job)) ||
      `${wait.name[0].toUpperCase()}${wait.name.slice(1)} job ${job.state}.`,
    { jobId, job, ...(hint ? { hint } : {}), ...(applied ? { writeOutcome: "applied" as const } : {}) },
  );
}

/** A job keeps why it failed as text, or as an object with a message. */
function jobError({ error }: Job) {
  const text = typeof error === "string" ? error : (error as { message?: unknown } | null | undefined)?.message;
  return typeof text === "string" ? text : undefined;
}
