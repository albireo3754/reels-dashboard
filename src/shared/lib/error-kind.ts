/**
 * What a failure means to whoever called, whatever layer it came from. Code below the CLI throws or registers a kind
 * and never a process exit code; src/agent/cli/outcome.ts alone turns a kind into a number.
 */
export type ErrorKind =
  /** The input has to change. Nothing was applied. */
  | "invalid"
  /** The input names something new that is already there, such as an output file. Nothing was applied. */
  | "exists"
  /** The input names something that is not there. Nothing was applied. */
  | "not_found"
  /** A connection, a permission, free space or another precondition is missing. Nothing was applied. */
  | "unavailable"
  /** Someone wrote after the caller read. Nothing was applied. */
  | "stale"
  /** Other work holds what the call needs. Nothing was applied. */
  | "busy"
  /** Saved data does not fit together: an id with two contents, or another schema version. */
  | "mismatch"
  /** The work was stopped at its time limit. */
  | "timeout"
  /** A file or a helper program on this Mac failed. */
  | "local_io"
  /** Nobody can say whether the work was done. */
  | "uncertain";
