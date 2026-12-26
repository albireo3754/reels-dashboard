import type { KeyAction } from "../../shared/lib/keymap";
import type { WorkbenchBridge } from "../../domain/workbench/workbench";
import { channels, events, ipcName, type Channel, type EventName } from "./channels";

/** The slice of Electron's ipcRenderer the bridge uses, so tests can pass a fake. */
export interface WorkbenchIpc {
  invoke(channel: string, ...args: unknown[]): Promise<any>;
  on(channel: string, listener: (event: unknown, value: unknown) => void): unknown;
  removeListener(
    channel: string,
    listener: (event: unknown, value: unknown) => void,
  ): unknown;
}

/** The WorkbenchBridge of the dashboard preload (window.reels.workbench), kept apart so tests can pass a fake ipc. */
export function createWorkbenchBridge(ipc: WorkbenchIpc): WorkbenchBridge {
  const invoke = (channel: Channel, ...args: unknown[]) =>
    ipc.invoke(ipcName(channel), ...args);
  const subscribe = (name: EventName, callback: (value: any) => void) => {
    const listener = (_event: unknown, value: unknown) => callback(value);
    ipc.on(name, listener);
    return () => {
      ipc.removeListener(name, listener);
    };
  };
  return {
    state: () => invoke(channels.workbench.state),
    chooseWorkspace: () => invoke(channels.workbench.chooseWorkspace),
    start: (input) => invoke(channels.workbench.start, input),
    snapshot: (id) => invoke(channels.workbench.snapshot, id),
    write: (id, data) => invoke(channels.workbench.write, id, data),
    resize: (id, cols, rows) => invoke(channels.workbench.resize, id, cols, rows),
    stop: (id) => invoke(channels.workbench.stop, id),
    remove: (id) => invoke(channels.workbench.remove, id),
    close: (id) => invoke(channels.workbench.close, id),
    setTerminalBackend: (id) => invoke(channels.workbench.setTerminalBackend, id),
    reattach: (id) => invoke(channels.workbench.reattach, id),
    hideWindow: () => invoke(channels.workbench.hideWindow),
    openPreview: () => invoke(channels.workbench.openPreview),
    onEvent: (callback) => subscribe(events.workbenchEvent, callback),
    // The payload is a KeyAction name (src/shared/lib/keymap.ts HOST_ACTIONS).
    onShortcut: (callback) =>
      subscribe(events.workbenchShortcut, (action) => {
        if (typeof action === "string") callback(action as KeyAction);
      }),
  };
}
