import { dialog } from "electron";
import { mkdir, mkdtemp, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { resolveGrantedFile, safeDocumentName } from "../../backend/storage/local-store";
import type { Arguments, CommandMethod, Groups, GroupDetail, Inspection } from "../../domain/photos/native-protocol";
import { photosCatalogDayInput, photosCatalogSelectInput, photosCatalogVerifyInput } from "../../domain/photos/photos-catalog";
import { validateRequest } from "../../engine/native/photosindex";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

/** Also returns the two operations that the agent tools share with these channels. */
export function registerPhotos(handle: Handle, {
  activity, store, native, demo, routeLibrary, photosCatalog, photosCall, photosPermission, photosSync, root,
  paths, fixture, photosDemo, window,
}: IpcContext) {
  const grants = new Set<string>();
  const imageGrants = new Set<string>();
  const destinations = new Set<string>();
  const demoDocuments = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  /** 방금 색인한 날짜: groups.list 응답만으로는 날짜를 알 수 없을 때 쓴다. */
  let photosIndexDate: string | undefined;
  /** groups.show/inspect의 자산을 저장 목록 상세로 줄인다. */
  const catalogAssets = (
    assets: Array<{
      id: string;
      mediaKind: "photo" | "video";
      publicFilename?: string;
      capturedAt?: string;
      durationSeconds: number;
    }>,
  ) =>
    assets.map((asset) => ({
      id: asset.id,
      mediaKind: asset.mediaKind,
      ...(asset.publicFilename ? { publicFilename: asset.publicFilename } : {}),
      ...(asset.capturedAt ? { capturedAt: asset.capturedAt } : {}),
      ...(asset.mediaKind === "video"
        ? { durationSeconds: asset.durationSeconds }
        : {}),
    }));
  const recordPhotosCatalog = async (
    method: CommandMethod,
    args: Arguments,
    result: unknown,
  ) => {
    try {
      if (method === "sync") {
        const sync = result as { indexRunID: string; localDate: string };
        photosIndexDate = sync.localDate;
        await photosCatalog.beginIndex({
          localDate: sync.localDate,
          indexRunId: sync.indexRunID,
          permission: await photosPermission(),
        });
        return;
      }
      if (method === "groups.list") {
        const groups = result as Groups;
        const localDate =
          args.date ?? groups.groups[0]?.localDate ?? photosIndexDate;
        if (!localDate) return;
        photosIndexDate = localDate;
        await photosCatalog.recordGroups({
          localDate,
          indexRunId: groups.indexRunID,
          level: groups.level,
          groups: groups.groups,
        });
        return;
      }
      if (method === "groups.show") {
        const detail = result as GroupDetail;
        await photosCatalog.enrich({
          localDate: detail.group.localDate,
          indexRunId: detail.indexRunID,
          assets: catalogAssets(detail.assets),
        });
        return;
      }
      if (method === "groups.inspect") {
        const inspection = result as Inspection;
        if (!photosIndexDate) return;
        await photosCatalog.enrich({
          localDate: photosIndexDate,
          indexRunId: inspection.indexRunID,
          assets: catalogAssets(inspection.packet.assets),
        });
      }
    } catch (error) {
      console.warn(
        "[photos-catalog]",
        error instanceof Error ? error.message : error,
      );
    }
  };
  /**
   * 저장된 날짜를 현재 Photos와 대조한다. 그 날짜가 지금 메모리 색인이 아니면
   * 다시 색인한다(현재 날짜 색인을 바꾼다). 원본은 읽기만 한다.
   */
  const verifyPhotosCatalogDay = async (localDate: string) => {
    const permission = await photosPermission();
    let groups: Groups;
    try {
      groups = (await photosCall("groups.list", {
        date: localDate,
        level: "fine",
      })) as Groups;
    } catch (error) {
      if (!/index-date-mismatch/.test(String(error))) throw error;
      const sync = (await photosCall("sync", { date: localDate })) as {
        indexRunID: string;
      };
      photosIndexDate = localDate;
      await photosCatalog.beginIndex({
        localDate,
        indexRunId: sync.indexRunID,
        permission,
      });
      groups = (await photosCall("groups.list", {
        date: localDate,
        level: "fine",
      })) as Groups;
    }
    return photosCatalog.recordGroups({
      localDate,
      indexRunId: groups.indexRunID,
      permission,
      level: groups.level,
      groups: groups.groups,
    });
  };
  const requestPhotos = async (method: unknown, args: unknown = {}) => {
    validateRequest(method, args);
    const input = { ...(args as Arguments) };
    const work = async () => {
      for (const key of ["file", "decision", "plan"])
        if (input[key]) await resolveGrantedFile(input[key], grants);
      if (input.to && !destinations.has(input.to))
        throw new Error("Choose a destination directory first");
      if (method === "export.plan" || method === "move.plan") {
        // 저장된 목록으로 만든 계획은 현재 자산과 대조를 통과해야 한다.
        const decision = await (input.decision
          ? readFile(input.decision, "utf8")
          : Promise.reject(new Error("no decision file")))
          .then((text) => JSON.parse(text) as Record<string, unknown>)
          .catch(() => undefined);
        if (
          decision &&
          typeof decision.indexRunID === "string" &&
          Array.isArray(decision.includedAssetIDs)
        ) {
          const check = await photosCatalog.check({
            indexRunId: decision.indexRunID,
            ...(typeof decision.groupID === "string"
              ? { groupId: decision.groupID }
              : {}),
            assetIds: decision.includedAssetIDs.filter(
              (id): id is string => typeof id === "string",
            ),
          });
          if (!check.allowed) throw new Error(check.message);
        }
      }
      if (method === "move.apply") {
        const result = await dialog.showMessageBox(window(), {
          type: "warning",
          buttons: ["취소", "검증 후 원본 이동"],
          defaultId: 0,
          cancelId: 0,
          message: "Photos 원본을 최근 삭제된 항목으로 이동할까요?",
          detail:
            "대상 업로드와 해시 검증 후 선택한 원본을 삭제합니다. 복사만 원하면 취소하세요.",
        });
        if (result.response !== 1) throw new Error("이동을 취소했어요.");
      }
      if (method === "groups.inspect" && !photosDemo) {
        const base = path.join(root, "evidence");
        await mkdir(base, { recursive: true, mode: 0o700 });
        input.output = await realpath(await mkdtemp(path.join(base, "page-")));
      }
      const demoInput = { ...input };
      for (const key of ["file", "decision", "plan"])
        if (demoDocuments.has(demoInput[key]))
          demoInput[key] = demoDocuments.get(demoInput[key])!;
      const result = photosDemo
        ? await demo.request(method, demoInput)
        : await native.request(method, input);
      await recordPhotosCatalog(method, input, result);
      if (method === "groups.inspect" && !photosDemo) {
        const inspection = result as Inspection;
        for (const sample of inspection.sampleFiles) {
          const resolved = await realpath(sample);
          if (!resolved.startsWith(input.output + path.sep))
            throw new Error("Evidence escaped output directory");
          imageGrants.add(resolved);
        }
      }
      if (method.endsWith(".apply"))
        await store.document(method.replace(".", "-") + "-receipt", result);
      return result;
    };
    if (method === "status") return work();
    const result = activity.run(() => queue.then(work));
    queue = result.catch(() => {});
    return result;
  };

  handle(channels.photos.request, requestPhotos);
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
    verifyPhotosCatalogDay(photosCatalogVerifyInput.parse(value).localDate),
  );
  handle(channels.photos.saveDocument, async (name: string, data: unknown) => {
    safeDocumentName(name);
    const file = await store.document(name, data);
    grants.add(file);
    if (fixture) {
      demoDocuments.set(
        file,
        await demo.saveDocument(path.basename(file), data),
      );
    }
    return file;
  });
  handle(channels.photos.openDocument, async () => {
    const result = await dialog.showOpenDialog(window(), {
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled) return null;
    const file = await realpath(result.filePaths[0]);
    const content = await readFile(file, "utf8");
    if (content.length > 1024 * 1024) throw new Error("Document too large");
    const data = JSON.parse(content);
    grants.add(file);
    if (fixture)
      demoDocuments.set(
        file,
        await demo.saveDocument(path.basename(file), data),
      );
    return { path: file, data };
  });
  handle(channels.photos.chooseDestination, async () => {
    if (fixture) {
      const destination = await demo.chooseDestination();
      if (destination) destinations.add(destination);
      return destination;
    }
    const result = await dialog.showOpenDialog(window(), {
      properties: ["openDirectory", "createDirectory"],
      defaultPath: paths.exportFolder,
    });
    if (result.canceled) return null;
    const destination = await realpath(result.filePaths[0]);
    destinations.add(destination);
    return destination;
  });
  handle(channels.photos.imageURL, async (file: string) => {
    if (fixture) {
      if (!file.startsWith("/demo/"))
        throw new Error("Image access was not granted");
      return demo.imageURL(file);
    }
    const resolved = await resolveGrantedFile(file, imageGrants);
    const image = await readFile(resolved);
    if (image.length > 20 * 1024 * 1024) throw new Error("Image too large");
    return `data:image/jpeg;base64,${image.toString("base64")}`;
  });
  handle(channels.routeMap.load, (id: string) => fixture ? demo.routeMap!.load(id) : routeLibrary.load(id));

  return { request: requestPhotos, verifyDay: verifyPhotosCatalogDay };
}
