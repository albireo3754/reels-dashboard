/**
 * The web draft of one content card on the mobile briefing site. `putDraft` uploads a local video (and
 * optionally a cover and copy text) as the card's one active draft, so it plays inside the card's page
 * without a download, and links the local files to the same dashboard card. It never creates a card and
 * never makes a new site.
 *
 * The site half is the Worker's draft API (packages/briefing/draft.ts is the shared contract). The site is
 * called directly with the bridge's own credential, so the upload needs neither the app nor the bridge;
 * only the card link needs the app.
 */
import { stat } from "node:fs/promises";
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
} from "../../../packages/briefing/model";
import type { PreviewTools } from "../../engine/media/preview-video";
import { errorMessage } from "../../shared/lib/errors";
import type { Credential } from "./bridge-credential";
import { added, linkCard, missingLinks, readCard, type DashboardCards, type Link, type Resource } from "./briefing-draft-card";
import { badInput, BriefingDraftFailed, siteFailure, type UploadState } from "./briefing-draft-error";
import { readGivenFile, type GivenFile } from "./briefing-draft-files";
import { draftSummary, readManifest, siteClient, unknownContent, unreachable, type SiteReply } from "./briefing-draft-site";
import { prepareVideo, type TranscodeMode } from "./briefing-draft-video";

export type SiteAccess = { credential: () => Promise<Credential>; fetch: typeof fetch; signal: AbortSignal };

export type DraftFiles = {
  projectId: string;
  video: GivenFile;
  cover: GivenFile | null;
  copy: GivenFile | null;
  /** Linked to the card with the video and cover; not uploaded. */
  document: GivenFile | null;
};
export type DraftOptions = {
  transcode: TranscodeMode;
  /** Link the files to the dashboard card. */
  link: boolean;
  /** Check everything, upload and link nothing. */
  dryRun: boolean;
  /** Download the stored video and cover again and compare them. */
  verifyDownload: boolean;
};
export type DraftWork = SiteAccess & {
  cards: DashboardCards;
  /** Null when this Mac has no ffprobe or FFmpeg. */
  media: PreviewTools | null;
  /** Where converted videos are kept. */
  cacheDir: string;
  /** Told what an interruption would leave behind; undefined when nothing was changed. */
  onUpload: (state: UploadState | undefined) => void;
};

export async function putDraft({ projectId, ...files }: DraftFiles, options: DraftOptions, work: DraftWork) {
  const { cards, media, cacheDir, signal } = work;
  const cover = files.cover && (await readGivenFile(files.cover, draftLimits.coverBytes));
  const coverType: DraftCoverType | null = cover ? sniffDraftCover(cover) : null;
  if (files.cover && !coverType) throw badInput("UNSUPPORTED_MEDIA", files.cover.label + " must be a JPEG, PNG or WebP image.", { part: "cover" });
  // An empty copy file is no copy, as in the contract: the part is left out and the revision does not count it.
  const copyFile = files.copy && (await readGivenFile(files.copy, draftLimits.copyBytes, true));
  const copy = copyFile && copyFile.byteLength ? copyFile : null;
  if (files.copy && copy)
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(copy);
    } catch {
      throw badInput("UNSUPPORTED_MEDIA", files.copy.label + " is not UTF-8 text.", { part: "copy" });
    }
  if (files.document && !(await stat(files.document.path).then((info) => info.isFile(), () => false)))
    throw badInput("FILE_UNREADABLE", files.document.label + " is not a file: " + files.document.path);

  const card = options.link ? await readCard(cards, projectId) : null;
  const resource = (role: string, file: GivenFile | null): Resource[] => (file ? [{ role, path: file.path, label: path.basename(file.path) }] : []);
  const wanted = [...resource("draft", files.video), ...resource("cover", files.cover), ...resource("document", files.document)];

  const video = await prepareVideo(files.video, options.transcode, media, cacheDir, signal);
  const revision = await draftRevisionFromDigests({
    video: await sha256Hex(video.bytes),
    cover: cover ? await sha256Hex(cover) : null,
    copy: copy ? await sha256Hex(copy) : null,
  });
  const site = siteClient(await work.credential(), work.fetch, signal);
  const current = await readManifest(site, projectId, signal);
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
  if (options.dryRun) {
    const missing = card ? await missingLinks(card, wanted) : [];
    return {
      ...result,
      dryRun: true,
      link: !options.link ? { state: "skipped" } : !card ? { state: "offline" } : { state: missing.length ? "would_link" : "already", added: added(missing) },
    };
  }

  if (!unchanged) {
    const form = new FormData();
    form.set(draftFields.video, new Blob([video.bytes], { type: "video/mp4" }), "draft.mp4");
    if (cover && coverType) form.set(draftFields.cover, new Blob([cover], { type: coverType }), "cover");
    if (copy) form.set(draftFields.copy, new Blob([copy], { type: draftCopyPart.type }), draftCopyPart.fileName);
    work.onUpload("unknown");
    let reply: SiteReply;
    try {
      reply = await site.json(draftBridgePath(projectId), {
        method: "PUT",
        body: form,
        headers: current ? { "If-Match": draftEtag(current.revision) } : { "If-None-Match": "*" },
      }, 600_000);
    } catch (error) {
      if (error instanceof BriefingDraftFailed) throw error;
      signal.throwIfAborted();
      throw siteFailure("UPLOAD_UNCERTAIN", "The upload did not finish cleanly (" + errorMessage(error) + "), so the site may or may not hold the new draft.", { upload: "unknown" });
    }
    if (reply.status !== 200) {
      work.onUpload(undefined);
      throw refusedUpload(reply, projectId);
    }
    if (reply.body?.revision !== revision)
      throw siteFailure("REVISION_UNEXPECTED", "The site stored a draft whose revision differs from the files sent, so the upload did not arrive intact.", { upload: "stored" });
  }
  const upload: UploadState = unchanged ? "unchanged" : "stored";
  work.onUpload(upload);

  // What the site now serves, read back: the server hashed the bytes it received itself.
  const stored = await readManifest(site, projectId, signal).catch((error) => {
    throw error instanceof BriefingDraftFailed ? new BriefingDraftFailed(error.code, error.message, { ...error.failure, upload }) : error;
  });
  // The Worker keeps a byte order mark as part of the text, so the comparison keeps it too.
  const expectedCopy = copy ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(copy) : null;
  if (!stored || stored.revision !== revision || stored.video.bytes !== video.bytes.byteLength || stored.hasCover !== !!cover || stored.copy !== expectedCopy)
    throw siteFailure("VERIFY_FAILED", "The site's draft does not match the files sent (revision, video size, cover or copy differ).", { upload });
  let verified: "manifest" | "download" = "manifest";
  if (options.verifyDownload) {
    const check = async (route: string, bytes: Uint8Array, name: string) => {
      const served = await site.bytes(route).catch((error) => {
        throw unreachable(error, signal);
      });
      if (!served || (await sha256Hex(served)) !== (await sha256Hex(bytes)))
        throw siteFailure("VERIFY_FAILED", "The " + name + " the site serves differs from the file sent.", { upload });
    };
    await check(draftVideoPath(projectId, revision), video.bytes, "video");
    if (cover) await check(draftCoverPath(projectId, revision), cover, "cover");
    verified = "download";
  }

  const link: Link = !options.link ? { state: "skipped" } : !card ? { state: "offline" } : await linkCard(cards, projectId, wanted, card);
  return { ...result, verified, link };
}

/** Why the site did not take the upload. */
function refusedUpload({ status, body }: SiteReply, projectId: string) {
  const code = body?.error as string | undefined;
  if (status === 404 && code === "UNKNOWN_CONTENT") return unknownContent(projectId);
  if (status === 404) return siteFailure("DRAFTS_UNSUPPORTED", "The deployed site does not take drafts yet (its Worker predates this command).");
  if (status === 412) return siteFailure("REVISION_MISMATCH", "The card's draft changed on the site while this upload was prepared.");
  if (status === 413 || status === 415)
    return badInput(code ?? "UNSUPPORTED_MEDIA", "The site refused the " + (body?.field ?? "upload") + " (" + (code ?? status) + ").", { part: body?.field });
  return siteFailure("SITE_ERROR", "The site answered " + status + (code ? " " + code : "") + " to the upload.", status >= 500 ? { status, upload: "unknown" } : { status });
}

/** The card's active draft on the site. */
export async function readDraft(projectId: string, { credential, fetch: fetcher, signal }: SiteAccess) {
  const site = siteClient(await credential(), fetcher, signal);
  const manifest = await readManifest(site, projectId, signal);
  return { contentId: projectId, url: draftCardUrl(site.origin, projectId), draft: manifest ? draftSummary(manifest) : null };
}
