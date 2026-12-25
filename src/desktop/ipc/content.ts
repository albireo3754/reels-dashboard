import { dialog, shell } from "electron";
import path from "node:path";
import { documentBlogStyles } from "../../backend/blog/blog-page-styles";
import { progressSnapshot } from "../../domain/content/project-progress";
import { SLOWMO_DEFAULT_SPEED } from "../../domain/editing/slowmo";
import { channels, events } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerContent(handle: Handle, {
  store, demo, agentSession, contentLibrary, convertGif, slowmo, editorService, boardMedia, cardNews, fixture,
  window, emit,
}: IpcContext) {
  handle(channels.dashboard.load, () => store.load());
  handle(channels.projects.listEdits, () => contentLibrary.listEdits());
  handle(channels.projects.progress, () => {
    const unified = store.unified();
    return unified ? progressSnapshot(unified.runs()) : null;
  });
  handle(channels.projects.merge, (input) => {
    agentSession.assertWritable();
    if (editorService.busy || cardNews.busy) throw new Error("편집·내보내기가 끝난 뒤 합쳐주세요.");
    return contentLibrary.merge(input);
  });
  handle(channels.projects.linkEdit, (input) => {
    agentSession.assertWritable();
    if (editorService.busy || cardNews.busy) throw new Error("편집·내보내기가 끝난 뒤 연결해주세요.");
    return contentLibrary.linkEdit(input);
  });
  handle(channels.dashboard.save, async (value: unknown, revision: unknown) => {
    if (typeof revision !== "string")
      throw new Error("현재 현황을 다시 조회해주세요.");
    await store.save(value, revision);
    emit(events.dashboardChanged, await store.load());
  });

  handle(channels.contentMedia.list, (id: string, folder?: string, offset?: number) =>
    fixture
      ? demo.contentMedia!.list(id, folder, offset)
      : contentLibrary.mediaPage(id, folder, offset),
  );
  handle(channels.contentMedia.thumbnail, (id: string, file: string) =>
    fixture
      ? demo.contentMedia!.thumbnail(id, file)
      : boardMedia.thumbnail(id, file),
  );
  handle(channels.contentMedia.text, async (id: string, file: string) => {
    if (fixture) return demo.contentMedia!.text(id, file);
    const doc = await contentLibrary.documentText(id, file);
    const blogStyles = await documentBlogStyles(file, doc.text);
    return blogStyles === undefined ? doc : { ...doc, blogStyles };
  });
  handle(channels.contentMedia.open, (id: string, file: string, options?: unknown) => {
    // Only an explicit boolean asks for a playback copy; anything else streams the original.
    const copy =
      typeof options === "object" &&
      options !== null &&
      (options as { copy?: unknown }).copy === true;
    const animated = (options as { animated?: unknown } | undefined)?.animated === true;
    return fixture
      ? demo.contentMedia!.open(id, file, { copy })
      : boardMedia.open(id, file, { copy, animated });
  });
  handle(channels.contentMedia.gif, async (id: string, file: string) => {
    if (fixture) throw new Error("UNSUPPORTED: 데모 화면에서는 GIF를 만들 수 없어요.");
    const checked = await contentLibrary.resolveMedia(id, file);
    if (!checked.info.isFile()) throw new Error("GIF_SOURCE: 영상 파일을 선택해주세요.");
    const parsed = path.parse(checked.path);
    const chosen = await dialog.showSaveDialog(window(), {
      title: "무음 GIF 저장",
      defaultPath: path.join(parsed.dir, `${parsed.name}.gif`),
      filters: [{ name: "GIF 이미지", extensions: ["gif"] }],
    });
    if (chosen.canceled || !chosen.filePath) return null;
    const outputPath = /\.gif$/i.test(chosen.filePath) ? chosen.filePath : `${chosen.filePath}.gif`;
    // The save panel already confirmed replacing an existing file.
    return convertGif({ sourcePath: checked.path, outputPath, overwrite: true });
  });
  handle(channels.contentMedia.slowmo, async (id: string, file: string, options: unknown) => {
    if (fixture) throw new Error("UNSUPPORTED: 데모 화면에서는 슬로우 영상을 만들 수 없어요.");
    const checked = await contentLibrary.resolveMedia(id, file);
    if (!checked.info.isFile()) throw new Error("SLOWMO_SOURCE: 영상 파일을 선택해주세요.");
    const settings = (options && typeof options === "object" ? options : {}) as { speed?: unknown; start?: unknown; end?: unknown };
    const finiteNumber = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    const speed = finiteNumber(settings.speed) ?? SLOWMO_DEFAULT_SPEED;
    const parsed = path.parse(checked.path);
    const chosen = await dialog.showSaveDialog(window(), {
      title: "슬로우 영상 저장",
      defaultPath: path.join(parsed.dir, `${parsed.name}-slow${Math.round(speed * 100)}.mov`),
      filters: [{ name: "동영상", extensions: ["mov", "mp4"] }],
    });
    if (chosen.canceled || !chosen.filePath) return null;
    const outputPath = /\.(mov|mp4)$/i.test(chosen.filePath) ? chosen.filePath : `${chosen.filePath}.mov`;
    // The save panel already confirmed replacing an existing file.
    const job = await slowmo.start({
      sourcePath: checked.path, outputPath, overwrite: true, speed,
      start: finiteNumber(settings.start), end: finiteNumber(settings.end),
    });
    return slowmo.wait(job.id);
  });
  handle(channels.dashboard.revealResource, async (id: unknown, resource: unknown) => {
    if (typeof id !== "string" || typeof resource !== "string")
      throw new Error("Invalid resource request");
    shell.showItemInFolder(await contentLibrary.resolveLinked(id, resource));
  });
}
