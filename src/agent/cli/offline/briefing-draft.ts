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
import { PREVIEW_PRESET } from "../../../engine/media/preview-preset.mjs";
import { actionOf, type CommandRecord, type Scope } from "../command";
import { profileRoot } from "../status";
import { localPath, type CliIO } from "../tool-input";
import { briefingDraftFailure, uploadDetails } from "./briefing-draft-errors";
import { bridgeCredential, dashboardCards, editorMedia, type AgentCall } from "./briefing-draft-sources";

export type BriefingDraftContext = {
  io: CliIO;
  scope: Pick<Scope, "signal" | "inFlight">;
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
const siteAccess = ({ io, scope, credential, fetch: fetcher }: BriefingDraftContext): SiteAccess => ({
  credential: credential ?? (() => bridgeCredential(io)),
  fetch: fetcher ?? fetch,
  signal: scope.signal,
});

type PutOptions = {
  "project-id": string;
  video: string;
  cover?: string;
  "copy-file"?: string;
  document?: string;
  transcode?: "auto" | "always" | "never";
  "no-link"?: boolean;
  "dry-run"?: boolean;
  "verify-download"?: boolean;
};

async function put(context: BriefingDraftContext, options: PutOptions) {
  const { io, scope } = context;
  const { "project-id": projectId, transcode = "auto" } = options;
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
  const data = await putDraft(files, { transcode, link: !options["no-link"], dryRun: !!options["dry-run"], verifyDownload: !!options["verify-download"] }, {
    ...siteAccess(context),
    cards: dashboardCards(agent),
    media: context.media === undefined ? await editorMedia(io) : context.media,
    cacheDir: context.cacheDir ?? io.env.REELS_DRAFT_CACHE ?? path.join(homedir(), "Library/Caches/Reels Dashboard/briefing-draft"),
    onUpload: (state) => {
      scope.inFlight = state && state !== "unchanged" ? uploadDetails(state, projectId) : undefined;
    },
  });
  return { data };
}

const action = actionOf<BriefingDraftContext>();
const projectId = {
  type: "string",
  value: "id",
  required: true,
  summary: "The dashboard card id (reels list-projects), e.g. content:sample.",
} as const;

export const briefingDraft: CommandRecord<BriefingDraftContext> = {
  name: "briefing-draft",
  summary: "One card's web draft (video, cover, copy) on the mobile briefing site: upload it so it plays in the card's page, and read it back.",
  needsApp: "partial",
  guide: "delivery",
  notes: `One active draft per card; put replaces it. Never creates a card, never makes another site, and the site stays
owner-only. The site address and key are the bridge's own (Keychain); never pass a key here.
Works without the app; only linking the files to the card needs it.`,
  examples: [
    "reels briefing-draft put --project-id content:sample --video ./draft.mp4 --cover ./cover.jpg --copy-file ./copy.md",
    "reels briefing-draft status --project-id content:sample",
  ],
  context: ({ io, scope }) => ({ io, scope, root: profileRoot(io) }),
  failure: (error, { values, usage }) => briefingDraftFailure(error, String(values["project-id"]), usage),
  actions: {
    put: action({
      summary: "Upload the draft of one existing content card, check it, and link the files to the card.",
      notes: `The video plays inside the card's page (data.url) without a download, with the Mac off too.
The same files give the same data.revision, so repeating put is safe: it answers unchanged true.
data.link.state is linked, already, skipped (--no-link), offline (app closed: upload done, link not)
or failed (data.link.code says why); the upload result stands in every case.`,
      options: {
        "project-id": projectId,
        video: {
          type: "string",
          value: "file",
          required: true,
          summary: `Local video. Uploaded as H.264 MP4 within 540x960 (${PREVIEW_PRESET}), at most 32 MiB.`,
        },
        cover: { type: "string", value: "file", summary: "JPEG, PNG or WebP poster, at most 2 MiB." },
        "copy-file": {
          type: "string",
          value: "file",
          summary: "UTF-8 text shown under the video (caption, comment drafts), at most 64 KiB.",
        },
        document: {
          type: "string",
          value: "file",
          summary: "A document to link to the card with the video and cover; it is not uploaded.",
        },
        transcode: {
          type: "string",
          choices: ["auto", "always", "never"],
          summary:
            "auto (default): upload the file as it is when it already fits, else a converted copy. always: convert. never: upload as it is or fail. The copy of a source file is kept in the user cache, so the same file gives the same revision again.",
        },
        "no-link": {
          type: "boolean",
          summary:
            "Upload only. Otherwise the video, cover and --document are linked to the card (roles draft, cover, document) when they are not linked yet; this needs the app.",
        },
        "dry-run": { type: "boolean", summary: "Check everything and print what would happen; no upload and no link." },
        "verify-download": {
          type: "boolean",
          summary: "After the upload, download the video and cover again and compare their hashes.",
        },
      },
      readOnly: (values) => values["dry-run"] === true,
      effects: { destructive: true, openWorld: true },
      examples: [
        "reels briefing-draft put --project-id content:sample --video ./draft.mp4 --cover ./cover.jpg --copy-file ./copy.md",
        "reels briefing-draft put --project-id content:sample --video ./draft.mp4 --dry-run",
      ],
      run: put,
    }),
    status: action({
      summary: "The card's active draft on the site; data.draft is null when there is none.",
      options: { "project-id": projectId },
      readOnly: true,
      effects: { openWorld: true },
      examples: ["reels briefing-draft status --project-id content:sample"],
      run: async (context, options) => ({ data: await readDraft(options["project-id"], siteAccess(context)) }),
    }),
  },
};
