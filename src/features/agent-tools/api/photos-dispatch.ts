import { findPhotos } from "../../../shared/photos-find";
import type { ToolName } from "../model/tools";
import { NOT_HANDLED, requirePort, type AgentPorts } from "./ports";

// Swift Codable omits nil optionals; expose an explicit terminal cursor in MCP.
function photosSearchPage(value: unknown) {
  const page = value as Record<string, unknown>;
  return { ...page, nextOffset: page.nextOffset ?? null };
}

export async function dispatchPhotosTool(
  name: ToolName,
  input: any,
  ports: AgentPorts,
): Promise<unknown> {
  switch (name) {
    case "reels_photos_status":
      return ports.photos("status", {});
    case "reels_photos_find":
      return findPhotos((method, args) => ports.photos(method, args), input);
    case "reels_photos_search":
      return photosSearchPage(await ports.photos("photos.search", {
        ...(input.text ? { text: input.text } : {}),
        ...(input.location ? { latitude: String(input.location.latitude), longitude: String(input.location.longitude), "radius-meters": String(input.location.radiusMeters) } : {}),
        ...(input.startDate ? { "start-date": input.startDate } : {}),
        ...(input.endDate ? { "end-date": input.endDate } : {}),
        "page-size": String(input.pageSize),
      }));
    case "reels_photos_search_page":
      return photosSearchPage(await ports.photos("photos.search.page", { "search-id": input.searchId, offset: String(input.offset), "page-size": String(input.pageSize) }));
    case "reels_photos_index":
      return ports.photos("sync", { date: input.date });
    case "reels_photos_groups":
      return ports.photos("groups.list", { level: input.level });
    case "reels_photos_group":
      return ports.photos("groups.show", {
        id: input.groupId,
        "index-run": input.indexRunId,
      });
    case "reels_photos_inspect":
      return ports.photos("groups.inspect", {
        id: input.groupId,
        "index-run": input.indexRunId,
        page: String(input.page),
        "page-size": String(input.pageSize),
        samples: String(input.pageSize),
      });
    case "reels_photos_catalog":
      return input.localDate
        ? requirePort(ports, "photosCatalog").day({
            localDate: input.localDate,
            includeAssets: input.includeAssets,
          })
        : requirePort(ports, "photosCatalog").overview();
    case "reels_photos_catalog_select":
      return requirePort(ports, "photosCatalog").select(input);
    case "reels_photos_catalog_verify":
      return requirePort(ports, "photosCatalog").verify({ localDate: input.localDate });
    case "reels_import_photos_bundle":
      ports.session.assertWritable();
      if (ports.editor.busy) throw new Error("BUSY");
      if (!ports.editor.importPhotosBundle) throw new Error("UNSUPPORTED");
      return ports.editor.importPhotosBundle(input);
    case "reels_import_photos_video":
      return ports.editor.fromPhotos({
        groupID: input.groupId,
        indexRunID: input.indexRunId,
        assetID: input.assetId,
      });
    default:
      return NOT_HANDLED;
  }
}
