import { PREVIEW_PRESET } from "../../../engine/media/preview-preset.mjs";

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

export const statusCommand = (projectId: string) =>
  "reels briefing-draft status --project-id " + (/^[\w@%+=:,./-]+$/.test(projectId) ? projectId : "'" + projectId.replaceAll("'", "'\\''") + "'");
