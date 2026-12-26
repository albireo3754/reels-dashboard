import { ipcMain, type BrowserWindow } from "electron";
import { ipcName, type Channel, type EventName } from "../../middleware/ipc/channels";
import { trustedIpcSender } from "../../middleware/ipc/ipc-trust";
import { liveWindow, type ShutdownSequence } from "../lifecycle/shutdown";
import type { RuntimePaths } from "../runtime-paths";
import type { Services } from "../services";
import type { BlogExtractor } from "../windows/blog-extractor";
import type { DesktopCanonicalEditor } from "../windows/canonical-editor";

/** What a domain file may use to answer its channels: the services, and the parts of the app main.ts owns. */
export interface IpcContext extends Services {
  root: string;
  paths: RuntimePaths;
  /** The demo run: no real credential, channel or library is read. */
  fixture: boolean;
  /** Photos calls use the demo library. */
  photosDemo: boolean;
  backgroundQA: boolean;
  /** The dashboard window at the time of the call; it may be closed already. */
  window(): BrowserWindow;
  /** Sends an event to the dashboard window, if there is one. */
  emit(name: EventName, value: unknown): void;
  shutdown: ShutdownSequence;
  /** Work is running that a restart would cut off. */
  busy(): boolean;
  canonicalEditor: DesktopCanonicalEditor;
  blogExtractor: BlogExtractor;
  /** Shared with the agent tools; quitting waits for it. */
  extractBlog(input: unknown): Promise<unknown>;
}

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
