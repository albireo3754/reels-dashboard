import { ipcMain, type BrowserWindow } from "electron";
import { liveWindow } from "../lifecycle/shutdown";
import { trustedIpcSender } from "../../middleware/ipc/ipc-trust";

/** Registers `reels:<name>`. The arguments come from the renderer, so the callback checks them. */
export type Handle = (name: string, fn: (...args: any[]) => unknown) => void;

/**
 * The only way a channel is registered: every call is checked before its callback runs.
 * Only the dashboard window's main frame passes: the blog tab's embedded editors are subframes.
 * `dashboardWindow` is asked on each call, because the window can be closed and opened again.
 */
export function createHandle(dashboardWindow: () => BrowserWindow | undefined): Handle {
  return (name, fn) =>
    ipcMain.handle(`reels:${name}`, async (event, ...args) => {
      const dashboard = liveWindow(dashboardWindow());
      if (
        !trustedIpcSender({
          sender: event.sender,
          frame: event.senderFrame,
          dashboard: dashboard && {
            sender: dashboard.webContents,
            frame: dashboard.webContents.mainFrame,
          },
        })
      )
        throw new Error("Untrusted IPC sender");
      return fn(...args);
    });
}
