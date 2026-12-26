import { AutopilotRefused, LinearReadFailed, type LinearReadFailure } from "../../../backend/autopilot/autopilot-error";
import { linearFailureHint } from "../../../backend/planning/linear-source";
import { CliError, exitCodes, type ErrorDetails } from "../outcome";

const refusals: Record<AutopilotRefused["code"], [code: string, details?: ErrorDetails]> = {
  STORE_UNREADABLE: ["STORE_UNREADABLE", { retry: "no" }],
  STATE_LOCKED: ["AUTOPILOT_BUSY"],
  RESULT_NOT_RECORDED: ["AUTOPILOT_BUSY", { retry: "no" }],
  LINEAR_TOOLS_MISSING: ["INTERNAL", { retry: "no" }],
};

const linearDetails = (failure: LinearReadFailure): ErrorDetails => ({
  hint: linearFailureHint[failure.reason], exitCode: exitCodes.toolError,
  retry: failure.reason === "linear_rate_limited" ? "wait" : "no", writeOutcome: "not_applied",
});

/** What the CLI reports for an error of the autopilot services. Any other error is returned as it is. */
export function autopilotFailure(error: unknown, prefix = ""): unknown {
  if (error instanceof LinearReadFailed)
    return new CliError(error.failure.reason.toUpperCase(), prefix + error.message, linearDetails(error.failure));
  if (!(error instanceof AutopilotRefused)) return error;
  const [code, details] = refusals[error.code];
  return new CliError(code, error.message, details);
}
