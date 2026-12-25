import { dialog } from "electron";
import { channels } from "../../middleware/ipc/channels";
import { liveWindow } from "../lifecycle/shutdown";
import type { Handle, IpcContext } from "./register";

export function registerBlog(handle: Handle, {
  blogs, blogResults, window, canonicalEditor, blogExtractor, extractBlog,
}: IpcContext) {
  handle(channels.blog.canonicalProjects, () => canonicalEditor.projects());
  handle(channels.blog.canonicalIssues, () => canonicalEditor.issues());
  handle(channels.blog.openCanonical, (projectId) =>
    canonicalEditor.open(String(projectId), liveWindow(window())?.webContents),
  );
  handle(channels.blog.closeCanonical, (projectId) => {
    const host = liveWindow(window());
    if (!host) return { close: true, unsaved: false };
    return canonicalEditor
      .confirmDiscard(host.webContents, host, String(projectId))
      .then((result) => {
        // The renderer removes the iframe next; the server goes once no frame is left.
        if (result.close) canonicalEditor.release(String(projectId), host.webContents);
        return result;
      });
  });
  handle(channels.blog.readDocument, (projectId, file) => blogs.readDocument(projectId, file));
  handle(channels.blog.results, () => blogResults.list());
  handle(channels.blog.readResult, (id) => blogResults.read(id));
  handle(channels.blog.previewResult, (id) => blogResults.preview(id));
  handle(channels.blog.addResult, async () => {
    const result = await dialog.showOpenDialog(window(), {title:"블로그 분석 결과 폴더 연결", properties:["openDirectory"]});
    return result.canceled ? null : blogResults.register(result.filePaths[0]);
  });
  handle(channels.blog.extract, (input) => extractBlog(input));
  handle(channels.blog.removeResult, (id) => blogResults.remove(id));
  handle(channels.blog.extractDirectory, () => blogExtractor.defaultParent());
  handle(channels.blog.chooseExtractDirectory, async () => {
    const result = await dialog.showOpenDialog(window(), { title: "블로그 추출 결과 저장 위치", properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? null : blogExtractor.setDefaultParent(result.filePaths[0]);
  });
  handle(channels.blog.load, (projectId) => blogs.load(projectId));
  handle(channels.blog.save, (draft) => blogs.save(draft));
}
