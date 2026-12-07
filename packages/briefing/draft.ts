/**
 * Web drafts on the briefing site: one active draft (video, optional cover, optional copy) per
 * existing content card. The Worker (apps/mobile-briefing) and the upload CLI (reels briefing-draft)
 * both use these names, limits and the revision formula, so neither side hardcodes the other's half.
 *
 * Upload:  PUT  /api/bridge/drafts/<id>   bridge headers, multipart/form-data (draftFields);
 *          all three parts are files, copy included (draftCopyPart), so its bytes arrive unchanged.
 *          If-None-Match: * for a first draft, If-Match: "<revision>" to replace that revision.
 *          The same content as the active draft is 200 {unchanged:true} whatever the condition says.
 * Read:    GET  /api/drafts/<id>          DraftManifest (bridge key or a signed-in viewer)
 *          GET|HEAD /api/drafts/<id>/video, /cover   Range, ?v=<revision> (409 when it differs)
 * Errors:  {error: DraftErrorCode, field?, revision?}
 */
export const draftContractVersion = "briefing-draft-v1";

export const draftLimits = {
  videoBytes: 32 * 1024 * 1024,
  coverBytes: 2 * 1024 * 1024,
  /** UTF-8 bytes of the copy text. */
  copyBytes: 64 * 1024,
} as const;

/** multipart/form-data field names. Each part is a file. */
export const draftFields = { video: "video", cover: "cover", copy: "copy" } as const;
export type DraftField = keyof typeof draftFields;
/**
 * How the uploader sends copy: its UTF-8 bytes as a file part. A plain text field is not byte-safe,
 * because multipart encoding rewrites its line breaks to CRLF and the revision would no longer match
 * (measured from Node FormData to workerd). The Worker still accepts a text field and hashes what arrived.
 */
export const draftCopyPart = { type: "text/plain;charset=utf-8", fileName: "copy.md" } as const;

export const draftVideoTypes = ["video/mp4"] as const;
export const draftCoverTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export type DraftCoverType = (typeof draftCoverTypes)[number];

export const draftErrorCodes = [
  "UNAUTHORIZED", // 401
  "UNKNOWN_CONTENT", // 404: the card is not in the latest completed snapshot
  "NOT_FOUND", // 404: no draft for this card (an older Worker also answers this to PUT)
  "SOURCE_CHANGED", // 409: ?v= names another revision
  "REVISION_MISMATCH", // 412: body carries the current revision, or null when there is none
  "TOO_LARGE", // 413 + field
  "UNSUPPORTED_MEDIA", // 415 + field
  "PRECONDITION_REQUIRED", // 428: neither If-Match nor If-None-Match
  "INVALID_DRAFT", // 400: not multipart, no video, or a malformed field
  "RELAY_UNAVAILABLE", // 503: no bucket
] as const;
export type DraftErrorCode = (typeof draftErrorCodes)[number];
export type DraftError = {
  error: DraftErrorCode;
  field?: DraftField;
  /** REVISION_MISMATCH only. */
  revision?: string | null;
};

export type DraftManifest = {
  contentId: string;
  revision: string;
  /** The uploaded text exactly as sent, or null. */
  copy: string | null;
  hasCover: boolean;
  video: { bytes: number };
  /** UTC ISO time the active draft was stored. */
  updatedAt: string;
};
export type DraftPutResult = { contentId: string; revision: string; unchanged: boolean };

const revisionPattern = /^[a-f0-9]{64}$/;
export const isDraftRevision = (value: unknown): value is string =>
  typeof value === "string" && revisionPattern.test(value);

export const draftBridgePath = (contentId: string) =>
  "/api/bridge/drafts/" + encodeURIComponent(contentId);
export const draftPath = (contentId: string) => "/api/drafts/" + encodeURIComponent(contentId);
const pinned = (path: string, revision?: string) =>
  revision ? path + "?v=" + revision : path;
export const draftVideoPath = (contentId: string, revision?: string) =>
  pinned(draftPath(contentId) + "/video", revision);
export const draftCoverPath = (contentId: string, revision?: string) =>
  pinned(draftPath(contentId) + "/cover", revision);
/** The card's page on the site; the draft plays inside it. */
export const draftCardUrl = (origin: string, contentId: string) =>
  new URL("/?content=" + encodeURIComponent(contentId), origin).href;

/** The value of ETag and If-Match for a revision. */
export const draftEtag = (revision: string) => '"' + revision + '"';
/** The revision an If-Match header names, or null when it is not one quoted revision. */
export function draftRevisionFromEtag(header: string | null | undefined): string | null {
  const match = /^"([a-f0-9]{64})"$/.exec(header?.trim() ?? "");
  return match ? match[1] : null;
}

type Bytes = Uint8Array | ArrayBuffer;
const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(bytes: Bytes): Promise<string> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // A copy with its own ArrayBuffer: subtle.digest takes neither a SharedArrayBuffer nor an offset view's whole pool.
  return hex(await crypto.subtle.digest("SHA-256", new Uint8Array(view)));
}

export type DraftDigests = {
  /** sha256 hex of the video bytes. */
  video: string;
  /** sha256 hex of the cover bytes; null or undefined without a cover. */
  cover?: string | null;
  /** sha256 hex of the copy's UTF-8 bytes; null or undefined without copy. */
  copy?: string | null;
};
/**
 * revision = sha256hex("briefing-draft-v1\n" + video + "\n" + (cover ?? "-") + "\n" + (copy ?? "-") + "\n").
 * MIME types and file names are not part of it: the same bytes are the same draft.
 */
export async function draftRevisionFromDigests({ video, cover, copy }: DraftDigests): Promise<string> {
  for (const digest of [video, cover, copy])
    if (digest != null && !revisionPattern.test(digest)) throw new Error("INVALID_DIGEST");
  if (!video) throw new Error("INVALID_DIGEST");
  const text = [draftContractVersion, video, cover ?? "-", copy ?? "-", ""].join("\n");
  return sha256Hex(new TextEncoder().encode(text));
}

/** The copy as the bytes that are hashed and sent. An empty copy is no copy: the part is left out. */
export function draftCopyBytes(copy: string | Bytes | null | undefined): Uint8Array | null {
  if (copy == null) return null;
  const bytes = typeof copy === "string" ? new TextEncoder().encode(copy)
    : copy instanceof Uint8Array ? copy : new Uint8Array(copy);
  return bytes.byteLength ? bytes : null;
}

export async function draftRevision(parts: {
  video: Bytes;
  cover?: Bytes | null;
  /** Text, or the bytes of the copy part. Used as sent: no trimming and no newline changes. */
  copy?: string | Bytes | null;
}): Promise<string> {
  const copy = draftCopyBytes(parts.copy);
  return draftRevisionFromDigests({
    video: await sha256Hex(parts.video),
    cover: parts.cover ? await sha256Hex(parts.cover) : null,
    copy: copy ? await sha256Hex(copy) : null,
  });
}

/** The cover type from its first bytes, or null when it is none of draftCoverTypes. */
export function sniffDraftCover(bytes: Uint8Array): DraftCoverType | null {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50)
    return "image/webp";
  return null;
}
/** An ISO base media file: a box named ftyp at offset 4. It does not prove H.264. */
export const looksLikeMp4 = (bytes: Uint8Array) =>
  bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
