/**
 * `reels briefing-draft put|status`: the web draft of one existing content card on the mobile
 * briefing site. `put` uploads a local video (and optionally a cover and copy text) as the card's one
 * active draft, so it plays inside the card's page without a download, and links the local files to the
 * same dashboard card. It never creates a card and never makes a new site.
 *
 * The site half is the Worker's draft API (packages/briefing/draft.ts is the shared contract). This
 * command talks to the site directly with the bridge's own credential, so the upload needs neither the
 * app nor the bridge; only the card link needs the app.
 */
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  draftBridgePath,
  draftCardUrl,
  draftCopyPart,
  draftCoverPath,
  draftEtag,
  draftFields,
  draftLimits,
  draftRevisionFromDigests,
  draftVideoPath,
  sha256Hex,
  sniffDraftCover,
  type DraftCoverType,
} from "../../../../packages/briefing/model";
import { callAgent } from "../../../middleware/agent/agent-socket";
import { errorMessage } from "../../../shared/lib/errors";
import { editorMedia, prepareVideo } from "../briefing-draft-media";
import {
  added,
  draftSummary,
  linkCard,
  missingLinks,
  readCard,
  readCredential,
  readManifest,
  siteClient,
  unknownContent,
  unreachable,
} from "../briefing-draft-site";
import {
  badInput,
  briefingDraftHelp,
  briefingDraftOptions,
  briefingDraftUsage,
  fail,
  readLocal,
  statusCommand,
  type AgentCall,
  type BriefingDraftContext,
  type BriefingDraftScope,
  type Link,
  type Resource,
  type SiteReply,
} from "../briefing-draft-types";
import { CliError, exitCodes, type ErrorDetails } from "../outcome";
import { localPath, parseOptions, wantsHelp } from "../tool-command";

export {
  briefingDraftCommands,
  briefingDraftHelp,
  briefingDraftOptions,
  briefingDraftUsage,
  briefingDraftValueWords,
  briefingDraftWords,
  type BriefingDraftContext,
  type BriefingDraftScope,
  type MediaTools,
  type VideoProbe,
} from "../briefing-draft-types";
export { startsWithMoov, uploadBlocker } from "../briefing-draft-media";

async function put(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  const { io } = context;
  const options = parseOptions(args, briefingDraftOptions, briefingDraftUsage);
  const projectId = options["project-id"];
  if (!projectId) throw badInput("USAGE", "put needs --project-id.");
  if (!options.video) throw badInput("USAGE", "put needs --video.");
  const mode = options.transcode ?? "auto";
  if (mode !== "auto" && mode !== "always" && mode !== "never") throw badInput("USAGE", "--transcode must be auto, always or never.");
  const dryRun = !!options["dry-run"];
  scope.readOnly = dryRun;
  const videoPath = localPath(options.video, "--video", io);
  const coverPath = options.cover === undefined ? null : localPath(options.cover, "--cover", io);
  const copyPath = options["copy-file"] === undefined ? null : localPath(options["copy-file"], "--copy-file", io);
  const documentPath = options.document === undefined ? null : localPath(options.document, "--document", io);

  const cover = coverPath && (await readLocal(coverPath, "--cover", draftLimits.coverBytes));
  const coverType: DraftCoverType | null = cover ? sniffDraftCover(cover) : null;
  if (cover && !coverType) throw badInput("UNSUPPORTED_MEDIA", "--cover must be a JPEG, PNG or WebP image.", { detail: "cover" });
  // An empty copy file is no copy, as in the contract: the part is left out and the revision does not count it.
  const copyFile = copyPath && (await readLocal(copyPath, "--copy-file", draftLimits.copyBytes, true));
  const copy = copyFile && copyFile.byteLength ? copyFile : null;
  if (copy)
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(copy);
    } catch {
      throw badInput("UNSUPPORTED_MEDIA", "--copy-file is not UTF-8 text.", { detail: "copy" });
    }
  if (documentPath && !(await stat(documentPath).then((info) => info.isFile(), () => false)))
    throw badInput("FILE_UNREADABLE", "--document is not a file: " + documentPath);

  const agent: AgentCall = context.agent ?? ((name, input) => callAgent(context.root, name, input, { signal: scope.signal }));
  const linking = !options["no-link"];
  const card = linking ? await readCard(agent, projectId) : null;
  const wanted: Resource[] = [
    { role: "draft", path: videoPath, label: path.basename(videoPath) },
    ...(coverPath ? [{ role: "cover", path: coverPath, label: path.basename(coverPath) }] : []),
    ...(documentPath ? [{ role: "document", path: documentPath, label: path.basename(documentPath) }] : []),
  ];

  const media = context.media === undefined ? await editorMedia(io) : context.media;
  const cacheDir = context.cacheDir ?? io.env.REELS_DRAFT_CACHE ?? path.join(homedir(), "Library/Caches/Reels Dashboard/briefing-draft");
  const video = await prepareVideo(videoPath, mode, media, cacheDir, scope.signal);
  const revision = await draftRevisionFromDigests({
    video: await sha256Hex(video.bytes),
    cover: cover ? await sha256Hex(cover) : null,
    copy: copy ? await sha256Hex(copy) : null,
  });
  const site = siteClient(await (context.credential ?? (() => readCredential(io)))(), context.fetch ?? fetch, scope);
  const current = await readManifest(site, projectId, scope);
  const unchanged = current?.revision === revision;
  const result = {
    contentId: projectId,
    revision,
    unchanged,
    url: draftCardUrl(site.origin, projectId),
    video: { bytes: video.bytes.byteLength, transcoded: video.transcoded, checked: video.checked, sourceBytes: video.sourceBytes },
    cover: cover ? { bytes: cover.byteLength, type: coverType } : null,
    copy: copy ? { bytes: copy.byteLength } : null,
    replaced: unchanged ? null : (current?.revision ?? null),
  };
  if (dryRun) {
    const missing = card ? await missingLinks(card, wanted) : [];
    return {
      data: {
        ...result,
        dryRun: true,
        link: !linking ? { state: "skipped" } : !card ? { state: "offline" } : { state: missing.length ? "would_link" : "already", added: added(missing) },
      },
    };
  }

  const inspect = { next: [statusCommand(projectId)], hint: "Repeating the same put is safe: the same files answer unchanged true." };
  if (!unchanged) {
    const form = new FormData();
    form.set(draftFields.video, new Blob([video.bytes], { type: "video/mp4" }), "draft.mp4");
    if (cover && coverType) form.set(draftFields.cover, new Blob([cover], { type: coverType }), "cover");
    if (copy) form.set(draftFields.copy, new Blob([copy], { type: draftCopyPart.type }), draftCopyPart.fileName);
    scope.inFlight = { retry: "inspect_first", writeOutcome: "unknown", ...inspect };
    let reply: SiteReply;
    try {
      reply = await site.json(draftBridgePath(projectId), {
        method: "PUT",
        body: form,
        headers: current ? { "If-Match": draftEtag(current.revision) } : { "If-None-Match": "*" },
      }, 600_000);
    } catch (error) {
      if (error instanceof CliError) throw error;
      scope.signal.throwIfAborted();
      throw fail("UPLOAD_UNCERTAIN", "The upload did not finish cleanly (" + errorMessage(error) + "), so the site may or may not hold the new draft.", {
        exitCode: exitCodes.uncertain, retry: "inspect_first", writeOutcome: "unknown", ...inspect,
      });
    }
    const code = reply.body?.error as string | undefined;
    if (reply.status !== 200) {
      scope.inFlight = undefined;
      if (reply.status === 404 && code === "UNKNOWN_CONTENT") throw unknownContent(projectId, "site");
      if (reply.status === 404)
        throw fail("DRAFTS_UNSUPPORTED", "The deployed site does not take drafts yet (its Worker predates this command).", { hint: "Deploy the current apps/mobile-briefing to the existing site, then run put again." });
      if (reply.status === 412)
        throw fail("REVISION_MISMATCH", "The card's draft changed on the site while this upload was prepared.", {
          exitCode: exitCodes.conflict, retry: "refresh_first", next: [statusCommand(projectId)],
          hint: "Check which draft should stay, then run put again; it reads the current revision itself.",
        });
      if (reply.status === 413 || reply.status === 415)
        throw badInput(code ?? "UNSUPPORTED_MEDIA", "The site refused the " + (reply.body?.field ?? "upload") + " (" + (code ?? reply.status) + ").", { detail: reply.body?.field });
      throw fail("SITE_ERROR", "The site answered " + reply.status + (code ? " " + code : "") + " to the upload.", reply.status >= 500 ? { retry: "inspect_first", writeOutcome: "unknown", ...inspect } : {});
    }
    if (reply.body?.revision !== revision)
      throw fail("REVISION_UNEXPECTED", "The site stored a draft whose revision differs from the files sent, so the upload did not arrive intact.", {
        retry: "inspect_first", writeOutcome: "applied", ...inspect,
      });
  }
  const applied: ErrorDetails = { retry: "inspect_first", writeOutcome: unchanged ? "none" : "applied", ...inspect };
  scope.inFlight = unchanged ? undefined : applied;

  // What the site now serves, read back: the server hashed the bytes it received itself.
  const stored = await readManifest(site, projectId, scope).catch((error) => {
    throw error instanceof CliError ? new CliError(error.code, error.message, { ...error.details, ...applied }) : error;
  });
  // The Worker keeps a byte order mark as part of the text, so the comparison keeps it too.
  const expectedCopy = copy ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(copy) : null;
  if (!stored || stored.revision !== revision || stored.video.bytes !== video.bytes.byteLength || stored.hasCover !== !!cover || stored.copy !== expectedCopy)
    throw fail("VERIFY_FAILED", "The site's draft does not match the files sent (revision, video size, cover or copy differ).", applied);
  let verified: "manifest" | "download" = "manifest";
  if (options["verify-download"]) {
    const check = async (route: string, bytes: Uint8Array, name: string) => {
      const served = await site.bytes(route).catch((error) => {
        throw unreachable(error, scope);
      });
      if (!served || (await sha256Hex(served)) !== (await sha256Hex(bytes)))
        throw fail("VERIFY_FAILED", "The " + name + " the site serves differs from the file sent.", applied);
    };
    await check(draftVideoPath(projectId, revision), video.bytes, "video");
    if (cover) await check(draftCoverPath(projectId, revision), cover, "cover");
    verified = "download";
  }

  const link: Link = !linking ? { state: "skipped" } : !card ? { state: "offline" } : await linkCard(agent, projectId, wanted, card);
  return { data: { ...result, verified, link } };
}

async function status(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  const { io } = context;
  scope.readOnly = true;
  const options = parseOptions(args, { "project-id": briefingDraftOptions["project-id"] }, briefingDraftUsage);
  const projectId = options["project-id"];
  if (!projectId) throw badInput("USAGE", "status needs --project-id.");
  const site = siteClient(await (context.credential ?? (() => readCredential(io)))(), context.fetch ?? fetch, scope);
  const manifest = await readManifest(site, projectId, scope);
  return { data: { contentId: projectId, url: draftCardUrl(site.origin, projectId), draft: manifest ? draftSummary(manifest) : null } };
}

export async function briefingDraftCommand(args: string[], context: BriefingDraftContext, scope: BriefingDraftScope) {
  const [command, ...rest] = args;
  if (command === undefined || wantsHelp(args, briefingDraftOptions)) {
    scope.readOnly = true;
    return { data: { help: briefingDraftHelp } };
  }
  if (command === "put") return put(rest, context, scope);
  if (command === "status") return status(rest, context, scope);
  throw badInput("USAGE", command.startsWith("-") ? "briefing-draft needs put or status first." : "Unknown briefing-draft command '" + command + "'. Use put or status.");
}
