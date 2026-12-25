import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { PREVIEW_PRESET } from "../../../scripts/mobile-briefing/preview-preset.mjs";
import { errorMessage } from "../../shared/lib/errors";
import { CliError, exitCodes, type ErrorDetails } from "./outcome";
import type { CliIO } from "./tool-command";

export const briefingDraftCommands = ["put", "status"] as const;
export const briefingDraftOptions = {
  "project-id": { type: "string" },
  video: { type: "string" },
  cover: { type: "string" },
  "copy-file": { type: "string" },
  document: { type: "string" },
  transcode: { type: "string" },
  "no-link": { type: "boolean" },
  "dry-run": { type: "boolean" },
  "verify-download": { type: "boolean" },
} as const;
export const briefingDraftUsage =
  "reels briefing-draft put --project-id <id> --video <file> [--cover <file>] [--copy-file <file>] [--document <file>] [--transcode auto|always|never] [--no-link] [--dry-run] [--verify-download] | reels briefing-draft status --project-id <id>";
export const briefingDraftHelp = `Usage: reels briefing-draft put --project-id <id> --video <file> [options]
       reels briefing-draft status --project-id <id>
The web draft of one existing content card on the mobile briefing site: the video plays inside the
card's page (data.url) without a download, with the Mac off too. One active draft per card; put
replaces it. Never creates a card, never makes another site, and the site stays owner-only.
put:
  --project-id       The dashboard card id (reels list-projects), e.g. content:sample.
  --video            Local video. Uploaded as H.264 MP4 within 540x960 (${PREVIEW_PRESET}), at most 32 MiB.
  --cover            JPEG, PNG or WebP poster, at most 2 MiB.
  --copy-file        UTF-8 text shown under the video (caption, comment drafts), at most 64 KiB.
  --document         A document to link to the card with the video and cover; it is not uploaded.
  --transcode        auto (default): upload the file as it is when it already fits, else a converted
                     copy. always: convert. never: upload as it is or fail. The copy of a source file
                     is kept in the user cache, so the same file gives the same revision again.
  --no-link          Upload only. Otherwise the video, cover and --document are linked to the card
                     (roles draft, cover, document) when they are not linked yet; this needs the app.
  --dry-run          Check everything and print what would happen; no upload and no link.
  --verify-download  After the upload, download the video and cover again and compare their hashes.
status: the card's active draft on the site (data.draft is null when there is none). Reads only.
The same files give the same data.revision, so repeating put is safe: it answers unchanged true.
data.link.state is linked, already, skipped (--no-link), offline (app closed: upload done, link not)
or failed (data.link.code says why); the upload result stands in every case.
The site address and key are the bridge's own (Keychain); never pass a key here. Works without the app.
Example: reels briefing-draft put --project-id content:sample --video ./draft.mp4 --cover ./cover.jpg --copy-file ./copy.md
Example: reels briefing-draft status --project-id content:sample`;
export const briefingDraftWords = () => [
  ...briefingDraftCommands,
  ...Object.keys(briefingDraftOptions).map((name) => "--" + name),
  "auto",
  "always",
  "never",
  "--help",
];
export const briefingDraftValueWords = () =>
  Object.entries(briefingDraftOptions)
    .filter(([, { type }]) => type !== "boolean")
    .map(([name]) => "--" + name);

export type Credential = { url: string; token: string };
export type VideoProbe = {
  /** Container names as ffprobe reports them, e.g. "mov,mp4,m4a,3gp,3g2,mj2". */
  format: string;
  video: { codec: string; pixelFormat: string; width: number; height: number; rotation: number; transfer: string } | null;
  audioCodecs: string[];
};
/** ffprobe and FFmpeg, replaceable in tests. */
export type MediaTools = {
  probe(file: string, signal: AbortSignal): Promise<VideoProbe>;
  /** Writes the h264-540-v1 derivative of source to target. */
  transcode(source: string, target: string, hdr: boolean, signal: AbortSignal): Promise<void>;
};
export type AgentCall = (name: string, args: unknown) => Promise<any>;
export type BriefingDraftContext = {
  io: CliIO;
  /** The app profile, for the card link. */
  root: string;
  /** Test seams; the CLI passes none of them. */
  fetch?: typeof fetch;
  credential?: () => Promise<Credential>;
  media?: MediaTools | null;
  agent?: AgentCall;
  /** Where converted videos are kept. Default: ~/Library/Caches/Reels Dashboard/briefing-draft. */
  cacheDir?: string;
};
export type BriefingDraftScope = {
  readOnly?: boolean;
  inFlight?: ErrorDetails;
  signal: AbortSignal;
};

export type SiteReply = { status: number; body: any };
export type Resource = { role: string; path: string; label: string };
export type Card = { project: Record<string, any> & { id: string; resources?: Resource[] }; updatedAt: string };
export type Link =
  | { state: "skipped" | "offline" }
  | { state: "already" | "linked"; added: { role: string; label: string }[] }
  | { state: "failed"; code: string; message: string };

const notApplied = { writeOutcome: "not_applied" } as const;
export const fail = (code: string, message: string, details: ErrorDetails = {}) =>
  new CliError(code, message, { exitCode: exitCodes.toolError, retry: "no", ...notApplied, ...details });
export const badInput = (code: string, message: string, details: ErrorDetails = {}) =>
  fail(code, message, { exitCode: exitCodes.usage, retry: "fix_input", usage: briefingDraftUsage, ...details });
export const localFailure = (code: string, message: string, details: ErrorDetails = {}) =>
  fail(code, message, { exitCode: exitCodes.localIo, ...details });
export const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1) + " MiB";
export const statusCommand = (projectId: string) =>
  "reels briefing-draft status --project-id " + (/^[\w@%+=:,./-]+$/.test(projectId) ? projectId : "'" + projectId.replaceAll("'", "'\\''") + "'");

/** The checkout this CLI runs from: dist-cli/reels.mjs or src/agent/cli/main.ts both sit under it. */
export async function repositoryRoot(script: string | undefined) {
  let folder = script ? path.dirname(script) : process.cwd();
  for (let depth = 0; depth < 6; depth++) {
    if (await stat(path.join(folder, "scripts/mobile-briefing/bridge.mjs")).then((info) => info.isFile(), () => false)) return folder;
    const parent = path.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return null;
}

export async function readLocal(file: string, flag: string, limit?: number, allowEmpty = false) {
  let info;
  try {
    info = await stat(file);
  } catch (error) {
    throw badInput("FILE_UNREADABLE", flag + ": " + errorMessage(error));
  }
  if (!info.isFile()) throw badInput("FILE_UNREADABLE", flag + " is not a file: " + file);
  if (!info.size && !allowEmpty) throw badInput("FILE_UNREADABLE", flag + " is empty: " + file);
  if (limit !== undefined && info.size > limit)
    throw badInput("TOO_LARGE", flag + " is " + mib(info.size) + "; the limit is " + mib(limit) + ".", { detail: flag.slice(2) });
  try {
    return new Uint8Array(await readFile(file));
  } catch (error) {
    throw localFailure("FILE_UNREADABLE", flag + ": " + errorMessage(error));
  }
}
