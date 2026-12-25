import { dialog } from "electron";
import { realpath } from "node:fs/promises";
import { photosCatalogDayInput, photosCatalogSelectInput, photosCatalogVerifyInput } from "../../domain/photos/photos-catalog";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerPhotos(handle: Handle, {
  demo, routeLibrary, photosCatalog, photosCatalogRecorder, photosRequests, photosSync, paths, fixture, window,
}: IpcContext) {
  handle(channels.photos.request, (method: unknown, args: unknown) => photosRequests.request(method, args));
  handle(channels.photosSync.get, (input: unknown) => photosSync.view(input));
  handle(channels.photosCatalog.overview, () => photosCatalog.overview());
  handle(channels.photosCatalog.day, (value: unknown) => {
    const input = photosCatalogDayInput.parse(value);
    return photosCatalog.day(input.localDate, {
      includeAssets: input.includeAssets ?? false,
    });
  });
  handle(channels.photosCatalog.select, (value: unknown) =>
    photosCatalog.select(photosCatalogSelectInput.parse(value)),
  );
  handle(channels.photosCatalog.verify, (value: unknown) =>
    photosCatalogRecorder.verifyDay(photosCatalogVerifyInput.parse(value).localDate),
  );
  handle(channels.photos.saveDocument, (name: string, data: unknown) => photosRequests.saveDocument(name, data));
  handle(channels.photos.openDocument, async () => {
    const result = await dialog.showOpenDialog(window(), {
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    return result.canceled ? null : photosRequests.openDocument(result.filePaths[0]);
  });
  handle(channels.photos.chooseDestination, async () => {
    if (fixture) {
      const destination = await demo.chooseDestination();
      if (destination) photosRequests.allowDestination(destination);
      return destination;
    }
    const result = await dialog.showOpenDialog(window(), {
      properties: ["openDirectory", "createDirectory"],
      defaultPath: paths.exportFolder,
    });
    if (result.canceled) return null;
    const destination = await realpath(result.filePaths[0]);
    photosRequests.allowDestination(destination);
    return destination;
  });
  handle(channels.photos.imageURL, async (file: string) => {
    if (!fixture) return photosRequests.imageURL(file);
    if (!file.startsWith("/demo/"))
      throw new Error("Image access was not granted");
    return demo.imageURL(file);
  });
  handle(channels.routeMap.load, (id: string) => fixture ? demo.routeMap!.load(id) : routeLibrary.load(id));
}
