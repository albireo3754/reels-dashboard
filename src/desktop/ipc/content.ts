import { shell } from "electron";
import { documentBlogStyles } from "../../backend/blog/blog-page-styles";
import { progressSnapshot } from "../../domain/content/project-progress";
import { channels, events } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerContent(handle: Handle, {
  store, demo, agentSession, contentLibrary, videoCopies, editorService, boardMedia, cardNews, fixture, emit,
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
    return videoCopies.gif(id, file);
  });
  handle(channels.contentMedia.slowmo, async (id: string, file: string, options: unknown) => {
    if (fixture) throw new Error("UNSUPPORTED: 데모 화면에서는 슬로우 영상을 만들 수 없어요.");
    return videoCopies.slowmo(id, file, options);
  });
  handle(channels.dashboard.revealResource, async (id: unknown, resource: unknown) => {
    if (typeof id !== "string" || typeof resource !== "string")
      throw new Error("Invalid resource request");
    shell.showItemInFolder(await contentLibrary.resolveLinked(id, resource));
  });
}
