import type { LinearRefresh } from "../planning/linear-source";

export type LinearReadFailure = Extract<LinearRefresh, { ok: false }>;

/** Autopilot work that could not go on. The caller decides how to report it; the CLI has its own codes. */
export class AutopilotRefused extends Error {
  constructor(
    readonly code:
      /** The config, planning or Dashboard file cannot be read. */
      | "STORE_UNREADABLE"
      /** Another process holds the state lock, and nothing was started. */
      | "STATE_LOCKED"
      /** The run ended, but the state lock was held, so its result is not written down. */
      | "RESULT_NOT_RECORDED"
      /** No Keychain and `fetch` were given. */
      | "LINEAR_TOOLS_MISSING",
    message: string,
  ) {
    super(message);
  }
}

/** A Linear read that a person asked for failed. A tick does not throw it: it reports the reason as its result. */
export class LinearReadFailed extends Error {
  constructor(readonly failure: LinearReadFailure) {
    super(`${failure.reason}${failure.detail ? ` (${failure.detail})` : ""}`);
  }
}
