/**
 * `reels briefing-draft`: the web draft of one content card on the mobile briefing site. The work is in
 * src/backend/briefing/briefing-draft.ts; this file reads the options and reports the result.
 */
import { homedir } from "node:os";
import path from "node:path";
import type { Credential } from "../../../backend/briefing/bridge-credential";
import { putDraft, readDraft, type SiteAccess } from "../../../backend/briefing/briefing-draft";
import type { PreviewTools } from "../../../engine/media/preview-video";
import { callAgent } from "../../../middleware/agent/agent-socket";
import { CliError, exitCodes, type ErrorDetails } from "../outcome";
import { localPath, parseOptions, wantsHelp, type CliIO } from "../tool-input";
import { briefingDraftFailure, uploadDetails } from "./briefing-draft-errors";
import { briefingDraftHelp, briefingDraftOptions, briefingDraftUsage } from "./briefing-draft-options";
import { bridgeCredential, dashboardCards, editorMedia, type AgentCall } from "./briefing-draft-sources";

export {
  briefingDraftCommands,
  briefingDraftHelp,
  briefingDraftOptions,
  briefingDraftUsage,
  briefingDraftValueWords,
  briefingDraftWords,
} from "./briefing-draft-options";

export type BriefingDraftContext = {
  io: CliIO;
  /** The app profile, for the card link. */
  root: string;
  /** Test seams; the CLI passes none of them. */
  fetch?: typeof fetch;
  credential?: () => Promise<Credential>;
  media?: PreviewTools | null;
  agent?: AgentCall;
  /** Where converted videos are kept. Default: ~/Library/Caches/Reels Dashboard/briefing-draft. */
  cacheDir?: string;
};
export type BriefingDraftScope = {
  readOnly?: boolean;
  inFlight?: ErrorDetails;
  signal: AbortSignal;
};

const usageError = (message: string) =>
  new CliError("USAGE", message, { exitCode: exitCodes.usage, retry: "fix_input", writeOutcome: "not_applied", usage: briefingDraftUsage });

const siteAccess = ({ io, credential, fetch: fetcher }: BriefingDraftContext, { signal }: BriefingDraftScope): SiteAccess => ({
  credential: credential ?? (() => bridgeCredential(io)),
  fetch: fetcher ?? fetch,
  signal,
});

async function put(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  const { io } = context;
  const options = parseOptions(args, briefingDraftOptions, briefingDraftUsage);
  const projectId = options["project-id"];
  if (!projectId) throw usageError("put needs --project-id.");
  if (!options.video) throw usageError("put needs --video.");
  const transcode = options.transcode ?? "auto";
  if (transcode !== "auto" && transcode !== "always" && transcode !== "never") throw usageError("--transcode must be auto, always or never.");
  const dryRun = !!options["dry-run"];
  scope.readOnly = dryRun;
  const given = (file: string, label: string) => ({ path: localPath(file, label, io), label });
  const optional = (file: string | undefined, label: string) => (file === undefined ? null : given(file, label));
  const files = {
    projectId,
    video: given(options.video, "--video"),
    cover: optional(options.cover, "--cover"),
    copy: optional(options["copy-file"], "--copy-file"),
    document: optional(options.document, "--document"),
  };
  const agent: AgentCall = context.agent ?? ((name, input) => callAgent(context.root, name, input, { signal: scope.signal }));
  try {
    const data = await putDraft(files, { transcode, link: !options["no-link"], dryRun, verifyDownload: !!options["verify-download"] }, {
      ...siteAccess(context, scope),
      cards: dashboardCards(agent),
      media: context.media === undefined ? await editorMedia(io) : context.media,
      cacheDir: context.cacheDir ?? io.env.REELS_DRAFT_CACHE ?? path.join(homedir(), "Library/Caches/Reels Dashboard/briefing-draft"),
      onUpload: (state) => {
        scope.inFlight = state && state !== "unchanged" ? uploadDetails(state, projectId) : undefined;
      },
    });
    return { data };
  } catch (error) {
    throw briefingDraftFailure(error, projectId);
  }
}

async function status(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  scope.readOnly = true;
  const options = parseOptions(args, { "project-id": briefingDraftOptions["project-id"] }, briefingDraftUsage);
  const projectId = options["project-id"];
  if (!projectId) throw usageError("status needs --project-id.");
  try {
    return { data: await readDraft(projectId, siteAccess(context, scope)) };
  } catch (error) {
    throw briefingDraftFailure(error, projectId);
  }
}

export async function briefingDraftCommand(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  const [command, ...rest] = args;
  if (command === undefined || wantsHelp(args, briefingDraftOptions)) {
    scope.readOnly = true;
    return { data: { help: briefingDraftHelp } };
  }
  if (command === "put") return put(rest, context, scope);
  if (command === "status") return status(rest, context, scope);
  throw usageError(command.startsWith("-") ? "briefing-draft needs put or status first." : "Unknown briefing-draft command '" + command + "'. Use put or status.");
}
