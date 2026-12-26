import { z } from "zod";
import { photoReviewStates } from "../../../domain/photos/photos-catalog";
import { findPhotos, photosFindInput } from "../../../domain/photos/photos-find";
import { getPhotosSyncInput } from "../../../domain/photos/photos-sync";
import { requirePort } from "../api/ports";
import { nativeID } from "../model/inputs";
import { projectSummary } from "../model/reads";
import { defineTool, toolGroup, type ToolFailure } from "../model/tool";

/** What the current date index holds. */
const dateIndex = { command: "photos-groups --level coarse" };
/** Group and asset ids belong to one index run; the groups list names the current one. */
const indexRun = { ...dateIndex, field: "indexRunID" };
const savedDay: ToolFailure = { state: { command: "photos-catalog", by: "localDate" } };

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const localDate = day.describe("A saved capture date, from photos_catalog.");
const groupId = nativeID.describe("id of a group of the current index.");
const indexRunId = nativeID.describe("The index run the group was read from; an older run is rejected.");
const candidates = z.number().int().min(1).max(10).default(5).describe("Items to scan in one call.");

// Swift Codable omits nil optionals; expose an explicit terminal cursor in MCP.
function searchPage(value: unknown) {
  const page = value as Record<string, unknown>;
  return { ...page, nextOffset: page.nextOffset ?? null };
}

export const photosGroup = toolGroup({ summary: "Read-only Photos search, index and inspect; import copies a video.", guide: "photos" }, {
  reels_photos_status: defineTool({
    summary: "Photos helper and permission state.",
    description:
      "Read Photos helper status and existing authorization. This does not grant Photos permission.",
    input: z.strictObject({}),
    readOnly: true,
    run: (ports) => ports.photos("status", {}),
  }),
  reels_photos_find: defineTool({
    summary: "Photos items of one date, by kind and name.",
    description:
      "Find Photos assets on one explicit local capture date by media kind, inclusive duration in seconds and filename substring. Defaults to videos. Replaces the current date index; reads metadata only, without OCR or content analysis. Returns every match with groupId/indexRunId/asset id for photos_inspect and import_photos_video. Originals remain untouched; import is a separate explicit action.",
    input: photosFindInput,
    readOnly: false,
    cli: { sample: { date: "2026-01-15", mediaKind: "video", minDuration: "90", maxDuration: "150" } },
    failure: { state: dateIndex },
    run: (ports, input) => findPhotos((method, args) => ports.photos(method, args), input),
  }),
  reels_photos_search: defineTool({
    summary: "Search Photos by place or text in images.",
    description:
      "Search Photos without knowing a capture date. Filter by GPS center/radius, OCR text, or both. Optional inclusive dates narrow the library. Creates a temporary candidate snapshot without replacing the current date index. OCR examines photo/video preview images, not every video frame; misses are possible. Returns scanned count, failures and nextOffset; continue pages even when matches is empty. No Photos changes.",
    input: z.strictObject({
      text: z.string().trim().min(1).max(100).optional().describe("Text to find in the image."),
      location: z
        .strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), radiusMeters: z.number().min(1).max(100000) })
        .optional()
        .describe("Only items taken within radiusMeters of this point."),
      startDate: day.optional().describe("First capture date to look at."),
      endDate: day.optional().describe("Last capture date to look at."),
      pageSize: candidates,
    }).refine(value => !!value.text || !!value.location, "Provide OCR text or location"),
    readOnly: true,
    cli: { sample: { text: "cafe" } },
    run: async (ports, input) =>
      searchPage(
        await ports.photos("photos.search", {
          ...(input.text ? { text: input.text } : {}),
          ...(input.location
            ? {
                latitude: String(input.location.latitude),
                longitude: String(input.location.longitude),
                "radius-meters": String(input.location.radiusMeters),
              }
            : {}),
          ...(input.startDate ? { "start-date": input.startDate } : {}),
          ...(input.endDate ? { "end-date": input.endDate } : {}),
          "page-size": String(input.pageSize),
        }),
      ),
  }),
  reels_photos_search_page: defineTool({
    summary: "Next page of a Photos search.",
    description:
      "Continue a Photos search snapshot using its searchId and nextOffset. Offset counts candidates scanned, not matches. Snapshots expire after 30 minutes or helper restart. OCR failures are reported separately. Does not change the current date index.",
    input: z.strictObject({
      searchId: nativeID.describe("searchId of the photos_search answer."),
      offset: z.number().int().min(0).describe("nextOffset of the page before."),
      pageSize: candidates,
    }),
    readOnly: true,
    run: async (ports, input) =>
      searchPage(
        await ports.photos("photos.search.page", {
          "search-id": input.searchId,
          offset: String(input.offset),
          "page-size": String(input.pageSize),
        }),
      ),
  }),
  reels_photos_index: defineTool({
    summary: "Index one capture date from Photos.",
    description:
      "Index an explicitly requested local capture date through the Photos helper. Requires existing Photos permission and returns index-run identifiers used by subsequent tools.",
    input: z.strictObject({ date: day.describe("Local capture date to index.") }),
    readOnly: false,
    lock: "photos-index",
    failure: { state: dateIndex },
    run: (ports, input) => ports.photos("sync", { date: input.date }),
  }),
  reels_photos_groups: defineTool({
    summary: "Groups of the indexed date.",
    description:
      "List groups from the current Photos index. Index-run identifiers are temporary, not persistent editing project IDs.",
    input: z.strictObject({
      level: z.enum(["coarse", "fine"]).describe("coarse joins items up to 2 hours and 500 m apart, about one visit; fine up to 30 minutes and 200 m."),
    }),
    readOnly: true,
    run: (ports, input) => ports.photos("groups.list", { level: input.level }),
  }),
  reels_photos_group: defineTool({
    summary: "Items of one group, with metadata.",
    description: "Read assets and metadata in one current Photos group.",
    input: z.strictObject({ groupId, indexRunId }),
    readOnly: true,
    failure: { revision: indexRun },
    run: (ports, input) => ports.photos("groups.show", { id: input.groupId, "index-run": input.indexRunId }),
  }),
  reels_photos_inspect: defineTool({
    summary: "Sample frames, OCR and privacy flags.",
    description:
      "Generate one bounded evidence page with sample paths, OCR and privacy flags. Does not move or delete Photos assets.",
    input: z.strictObject({
      groupId,
      indexRunId,
      page: z.number().int().min(1).describe("Page number, from 1."),
      pageSize: z.number().int().min(1).max(10).describe("Items on one page."),
    }),
    readOnly: true,
    failure: { revision: indexRun },
    run: (ports, input) =>
      ports.photos("groups.inspect", {
        id: input.groupId,
        "index-run": input.indexRunId,
        page: String(input.page),
        "page-size": String(input.pageSize),
        samples: String(input.pageSize),
      }),
  }),
  reels_photos_catalog: defineTool({
    summary: "Saved capture dates and review choices.",
    description:
      "Read the saved Photos capture list: every date indexed through this app, its groups, asset counts, included/excluded choices and linked edit projects. Survives app and helper restarts, so a different date can be inspected without re-indexing. With localDate, returns that day's saved view; includeAssets adds per-asset metadata and review state (bounded by the saved list). Reads the app profile only: no Photos access, no originals copied. Use photos_catalog_verify before trusting a saved list for new work.",
    input: z.strictObject({
      localDate: localDate.optional().describe("Read this day. Omit for the list of saved dates."),
      includeAssets: z.boolean().default(false).describe("Add each item with its metadata and review state."),
    }),
    readOnly: true,
    run: (ports, input) =>
      input.localDate
        ? requirePort(ports, "photosCatalog").day({ localDate: input.localDate, includeAssets: input.includeAssets })
        : requirePort(ports, "photosCatalog").overview(),
  }),
  reels_photos_catalog_select: defineTool({
    summary: "Include or exclude items of a saved date.",
    description:
      "Record the review decision (included, excluded or undecided) for assets of one saved capture date, so it is restored after restart and visible to the desktop UI. Only the saved list changes: Photos originals, albums and metadata stay untouched. Asset IDs the saved list does not know are reported as unknownAssetIds and ignored. Nothing is exported, moved or deleted.",
    input: z.strictObject({
      localDate,
      assetIds: z.array(nativeID).min(1).max(500).describe("ids of items of that date."),
      state: z.enum(photoReviewStates).describe("The decision for all of them; undecided takes it back."),
    }),
    readOnly: false,
    cli: { sample: { state: "included" } },
    failure: savedDay,
    run: (ports, input) => requirePort(ports, "photosCatalog").select(input),
  }),
  reels_photos_catalog_verify: defineTool({
    summary: "Compare a saved date with Photos now.",
    description:
      "Compare a saved Photos capture date with what Photos holds now. Re-indexes that date only when it is not the current in-memory index (this replaces the current date index, like photos_find), then records the new run and reports added and missing assets, index-run and permission changes, and which reviewed assets disappeared. A limited permission is reported as permission-limited, not as deletion. Reads Photos metadata only; no original is copied, moved or deleted, and an export or move must not be planned from the saved list before this passes.",
    input: z.strictObject({ localDate }),
    readOnly: false,
    failure: savedDay,
    run: (ports, input) => requirePort(ports, "photosCatalog").verify({ localDate: input.localDate }),
  }),
  reels_get_photos_sync: defineTool({
    summary: "Reports of the daily Photos sync.",
    description:
      "Read the reports of the daily Photos sync, newest first: status (copied, nothing-new, permission-required, disk-limit, partial, interrupted, failed, running), capture dates read, copied videos/photos and bytes, skipped (known, screenshots, excluded, missingCopy), failures and remaining items that the next run retries, and each visit with its time, counts and the cards that already used it. Counts are absent when Photos could not be read; do not report them as zero. Read-only and works without Photos permission. The sync only copies into app storage; to put a visit on a card use reels_import_photos_bundle, which reuses these copies.",
    input: getPhotosSyncInput,
    readOnly: true,
    run: (ports, input) => requirePort(ports, "photosSync").get(input),
  }),
  reels_import_photos_bundle: defineTool({
    summary: "Copy one visit's Photos items to a card.",
    description:
      "Default way to bring one visit's Photos material to the dashboard: copy every photo and video of a current Photos group (or only the listed assetIds) into app storage and attach them all to one existing content card. Videos become edit projects linked to that card (no separate card per video, no merge needed); photos and Live Photo motion videos become footage resources on the card. Photos originals stay untouched: read and copy only, no deletion, move, album or metadata change. Idempotent: assets imported before are reused, not copied again, so rerunning after a partial failure is safe. A video already linked to another card stays there and is reported as linked-elsewhere with ownerId. Per-asset failures are reported, not retried. A large group or iCloud download can outlast one call; the import keeps running in the app, and repeating the same call later returns the result without copying again. Split very large groups with assetIds.",
    input: z.strictObject({
      projectId: z.string().min(1).max(160).describe("Existing content card ID, e.g. content:example."),
      groupId,
      indexRunId,
      assetIds: z.array(nativeID).min(1).max(500).optional().describe("Subset of the group; omit to import the whole group."),
    }),
    readOnly: false,
    lock: "editor",
    cli: { ids: { projectId: "content-card" } },
    failure: { state: { command: "get-content", by: "projectId" }, revision: indexRun },
    run: ({ editor, session }, input) => {
      session.assertWritable();
      if (editor.busy) throw new Error("BUSY");
      if (!editor.importPhotosBundle) throw new Error("UNSUPPORTED");
      return editor.importPhotosBundle(input);
    },
  }),
  reels_import_photos_video: defineTool({
    summary: "Make an editing project from a Photos video.",
    description:
      "Import a selected video from the current Photos index into a new edit project. Copies the original into app storage through the checked materialization service; the Photos original stays untouched (no deletion, move, album or metadata change). Use this to put Photos videos on the dashboard.",
    input: z.strictObject({
      groupId,
      indexRunId,
      assetId: nativeID.describe("id of a video in the group."),
    }),
    readOnly: false,
    failure: { list: projectSummary, revision: indexRun },
    run: ({ editor }, input) =>
      editor.fromPhotos({ groupID: input.groupId, indexRunID: input.indexRunId, assetID: input.assetId }),
  }),
});
