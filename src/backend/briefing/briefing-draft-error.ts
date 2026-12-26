/** What the upload did to the card's draft on the site, once it was sent. */
export type UploadState =
  /** Sent, and the answer did not say whether it was stored. */
  | "unknown"
  | "stored"
  /** The site already held the same files, so nothing was sent. */
  | "unchanged";

export type DraftFailure = {
  /** Who turned it down. "dashboard" has no such card; "app" is the running app's own error code. */
  by: "input" | "local" | "site" | "dashboard" | "app";
  /** The part at fault: video, cover or copy. */
  part?: string;
  /** The given file at fault, as the caller names it. */
  label?: string;
  /** A converted copy would be accepted, but converting was turned off. */
  convertible?: boolean;
  /** The HTTP status the site answered. */
  status?: number;
  /** Absent when nothing was sent, or when the site refused it. */
  upload?: UploadState;
};

/** The web draft of a card could not be read or stored. The caller decides how to report it; the CLI has its own codes. */
export class BriefingDraftFailed extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly failure: DraftFailure,
  ) {
    super(message);
  }
}

export const badInput = (code: string, message: string, failure: Omit<DraftFailure, "by"> = {}) =>
  new BriefingDraftFailed(code, message, { by: "input", ...failure });
export const localFailure = (code: string, message: string) => new BriefingDraftFailed(code, message, { by: "local" });
export const siteFailure = (code: string, message: string, failure: Omit<DraftFailure, "by"> = {}) =>
  new BriefingDraftFailed(code, message, { by: "site", ...failure });
