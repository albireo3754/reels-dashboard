// Follow a render job to a terminal state for `reels call --wait` / `start-render --wait`.
import { setTimeout as delay } from "node:timers/promises";
import type { RenderJob } from "../../domain/editing/editor";
import { callAgent } from "../../middleware/agent/agent-socket";
import type { CallScope } from "./call";
import { guidance } from "./call-guidance";
import { agentFailure, CliError } from "./outcome";
import type { CliIO } from "./tool-command";

const defaultPollMs = 1000;

/** Exhaustive in both directions, so a state added to `RenderJob` fails the type check here. */
const renderStates = {
  running: true,
  completed: true,
  cancelled: true,
  failed: true,
} satisfies Record<RenderJob["state"], true>;

function asJob(value: unknown): RenderJob {
  const job = value as Partial<RenderJob> | null;
  if (
    typeof job?.id !== "string" ||
    !Object.hasOwn(renderStates, job.state ?? "")
  )
    throw new CliError("RESPONSE_INVALID", "App response is not a render job.");
  return job as RenderJob;
}

type WaitOptions = {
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
  const { root, io, scope, timeoutMs, waitLimitMs, applied } = options;
  let job = asJob(value);
  const jobId = job.id;
  const context = {
    jobId,
    next: [`reels get-render-job --job-id ${jobId} --wait`],
    ...(applied ? { writeOutcome: "applied" as const } : {}),
  };
  scope.wait = { ...context, job, retry: "safe" };
  const limit = new AbortController();
  const stopped = AbortSignal.any([scope.signal, limit.signal]);
  const timer =
    waitLimitMs === undefined
      ? undefined
      : setTimeout(() => limit.abort(), waitLimitMs);
  /** `run` turns a signal into its own report, so only the wait limit is worded here. */
  const stopIfAsked = () => {
    if (limit.signal.aborted)
      throw new CliError(
        "WAIT_TIMEOUT",
        "Stopped waiting; the render keeps running in the app.",
        { ...context, job },
      );
    scope.signal.throwIfAborted();
  };
  let last = "";
  try {
    io.stderr(`reels: waiting for render job ${jobId}\n`);
    while (true) {
      const line =
        `${job.state} ${job.phase ?? ""} ${job.progress ?? ""}`.trim();
      if (line !== last) io.stderr(`reels: ${jobId} ${line}\n`);
      last = line;
      if (job.state !== "running") break;
      await delay(io.pollMs ?? defaultPollMs, undefined, {
        signal: stopped,
      }).catch(() => {});
      stopIfAsked();
      try {
        job = asJob(
          await callAgent(
            root,
            "reels_get_render_job",
            { jobId },
            { timeoutMs, signal: stopped },
          ),
        );
        scope.wait.job = job;
      } catch (error) {
        stopIfAsked();
        const failure =
          error instanceof CliError
            ? error
            : agentFailure(error, (code) =>
                guidance(code, {}, "reels_get_render_job"),
              );
        Object.assign(failure.details, context, { job });
        // The id was right when the wait began; no other input brings the job back.
        if (failure.code === "RENDER_JOB_NOT_FOUND")
          Object.assign(failure.details, { next: ["reels status"], retry: "no" });
        throw failure;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  if (job.state === "completed") return job;
  const failed = job.state === "failed";
  throw new CliError(
    failed ? "RENDER_FAILED" : "RENDER_CANCELLED",
    (failed && job.error) || `Render job ${job.state}.`,
    { jobId, job, ...(applied ? { writeOutcome: "applied" as const } : {}) },
  );
}
