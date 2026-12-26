import { BriefingDraftFailed, type UploadState } from "../../../backend/briefing/briefing-draft-error";
import { bridgeAgent } from "../../../backend/briefing/bridge-credential";
import { PREVIEW_PRESET } from "../../../engine/media/preview-preset.mjs";
import { projectSummary } from "../../tools";
import { CliError, exitCodes, type ErrorDetails } from "../outcome";
import { shellArg } from "../tool-command";

const statusCommand = (projectId: string) => "reels briefing-draft status --project-id " + shellArg(projectId);

/** What to do once an upload may have changed the draft. */
export const uploadDetails = (upload: UploadState, projectId: string): ErrorDetails => ({
  retry: "inspect_first",
  writeOutcome: ({ unknown: "unknown", stored: "applied", unchanged: "none" } as const)[upload],
  next: [statusCommand(projectId)],
  hint: "Repeating the same put is safe: the same files answer unchanged true.",
});

const localHints: Record<string, string> = {
  MEDIA_TOOLS_MISSING:
    "Run npm run build:editor in the repository, or set REELS_PREVIEW_FFMPEG and REELS_PREVIEW_FFPROBE to absolute paths. --transcode never uploads an MP4 without checking it.",
  CREDENTIAL_UNAVAILABLE:
    "The bridge's site address and key come from the Keychain (the " + bridgeAgent + " LaunchAgent names the account). Tests set REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE (0600). Never pass a key as an argument.",
};

function siteDetails(code: string, status: number | undefined, projectId: string): ErrorDetails {
  switch (code) {
    case "UNKNOWN_CONTENT":
      return {
        next: [`reels ${projectSummary}`],
        hint: "A card made a moment ago reaches the site with the next sync (about a minute, with the app and the bridge running). Capture groups (capture:...) take no draft.",
      };
    case "SITE_UNREACHABLE":
      return { retry: "safe" };
    case "SITE_RESPONSE_INVALID":
      return { retry: "inspect_first", writeOutcome: "unknown" };
    case "SITE_ERROR":
      return status !== undefined && status >= 500 ? { retry: "safe" } : {};
    case "UPLOAD_UNCERTAIN":
      return { exitCode: exitCodes.uncertain };
    case "DRAFTS_UNSUPPORTED":
      return { hint: "Deploy the current apps/mobile-briefing to the existing site, then run put again." };
    case "REVISION_MISMATCH":
      return {
        exitCode: exitCodes.conflict,
        retry: "refresh_first",
        next: [statusCommand(projectId)],
        hint: "Check which draft should stay, then run put again; it reads the current revision itself.",
      };
    default:
      return {};
  }
}

function details({ code, failure }: BriefingDraftFailed, projectId: string, usage: string): ErrorDetails {
  switch (failure.by) {
    case "input": {
      // A file over its limit is named by its option, anything else by the part of the draft.
      const detail = failure.label?.replace(/^--/, "") ?? failure.part;
      return {
        exitCode: exitCodes.usage,
        retry: "fix_input",
        usage,
        ...(detail === undefined ? {} : { detail }),
        ...(failure.convertible ? { hint: "Leave out --transcode never to upload a converted copy (" + PREVIEW_PRESET + ")." } : {}),
      };
    }
    case "local":
      return { exitCode: exitCodes.localIo, ...(localHints[code] ? { hint: localHints[code] } : {}) };
    case "dashboard":
      return { next: [`reels ${projectSummary}`] };
    case "app":
      return { next: ["reels status"] };
    case "site":
      return siteDetails(code, failure.status, projectId);
  }
}

/** What the CLI reports for an error of the briefing draft services. Any other error is returned as it is. */
export function briefingDraftFailure(error: unknown, projectId: string, usage: string): unknown {
  if (!(error instanceof BriefingDraftFailed)) return error;
  const { upload } = error.failure;
  return new CliError(error.code, error.message, {
    exitCode: exitCodes.toolError,
    retry: "no",
    writeOutcome: "not_applied",
    ...details(error, projectId, usage),
    ...(upload ? uploadDetails(upload, projectId) : {}),
  });
}
