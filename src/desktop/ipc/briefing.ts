import { dialog, shell } from "electron";
import { writeFile } from "node:fs/promises";
import { readMobileBriefingStatus } from "../../backend/briefing/mobile-briefing";
import { syncSnapshot } from "../../backend/briefing/sync";
import { toSnapshot } from "../../domain/content/data";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerBriefing(handle: Handle, { store, root, window }: IpcContext) {
  handle(channels.mobileBriefing.status, () => readMobileBriefingStatus(root));
  handle(channels.mobileBriefing.open, async () => {
    const status = await readMobileBriefingStatus(root);
    if (!status.siteUrl)
      throw new Error("브리핑 사이트 연결 정보를 확인해주세요.");
    await shell.openExternal(status.siteUrl);
  });
  handle(channels.snapshot.export, async () => {
    const snapshot = toSnapshot(await store.load());
    const result = await dialog.showSaveDialog(window(), {
      defaultPath: "snapshot.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, JSON.stringify(snapshot, null, 2) + "\n", {
      mode: 0o600,
    });
    return result.filePath;
  });
  handle(channels.snapshot.sync, async (endpoint: unknown, token: unknown) =>
    syncSnapshot(await store.load(), endpoint, token),
  );
}
