import { ipcMain, type BrowserWindow } from "electron";
import { liveWindow } from "../lifecycle/shutdown";
import { ipcName, type Channel } from "../../middleware/ipc/channels";
import { trustedIpcSender } from "../../middleware/ipc/ipc-trust";

/** Answers one channel. The arguments come from the renderer, so the callback checks them. */
export type Handle = (channel: Channel, fn: (...args: any[]) => unknown) => void;

/**
 * The only way a channel is registered: every call is checked before its callback runs.
 * Only the dashboard window's main frame passes: the blog tab's embedded editors are subframes.
 * `dashboardWindow` is asked on each call, because the window can be closed and opened again.
 */
export function createHandle(dashboardWindow: () => BrowserWindow | undefined): Handle {
  return (channel, fn) =>
    ipcMain.handle(ipcName(channel), async (event, ...args) => {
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

/** Answers each channel of `group` with the method of the same name. */
export function handleMethods<Method extends string>(
  handle: Handle,
  group: Record<Method, Channel>,
  service: Record<NoInfer<Method>, (...args: any[]) => unknown>,
) {
  for (const method of Object.keys(group) as Method[])
    handle(group[method], (...args) => service[method](...args));
}
