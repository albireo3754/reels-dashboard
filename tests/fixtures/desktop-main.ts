import { build } from "esbuild";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

type Handler = (event: unknown, ...args: unknown[]) => Promise<any>;
type DialogName = "showOpenDialog" | "showSaveDialog" | "showMessageBox";

/** Demo mode in the background: no real credential, channel or library is read. */
export const startDemoMain = () => startMain({ REELS_DEMO: "1", REELS_BACKGROUND_QA: "1" });

/**
 * Runs the real src/desktop/main.ts in this process, on a stand-in for Electron, so a unit test can call a
 * channel as the dashboard window does. The profile and the home folder are temporary and nothing is shown.
 * `prepare` fills them before main.ts loads and returns more environment for it. One run per test file,
 * because main.ts reads the environment when it loads.
 */
export async function startMain(
  mode: { REELS_DEMO: "0" | "1"; REELS_BACKGROUND_QA: "0" | "1" },
  prepare: (folder: string, profile: string) => Promise<Record<string, string>> = async () => ({}),
) {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "reels-main-test-")));
  const profile = path.join(folder, "profile");
  await mkdir(profile);
  for (const name of ["REELS_WORKFLOW_URL", "REELS_DEV_MODE", "REELS_TERMINAL_BACKEND", "PHOTOSINDEX_EXPORT_ROOT"]) delete process.env[name];
  Object.assign(process.env, {
    ...mode,
    HOME: folder,
    REELS_USER_DATA: profile,
    REELS_WORKFLOW_PORT: "0",
    REELS_WORKFLOW_DATA: path.join(folder, "workflow"),
    REELS_MCP_PORT: "0",
    ...await prepare(folder, profile),
  });

  // Electron sets this one; plain Node does not.
  Object.assign(process, { resourcesPath: folder });

  const handlers = new Map<string, Handler>();
  const sent: string[] = [];
  const cancelled = async (..._args: any[]): Promise<any> => ({ canceled: true, filePaths: [], response: 0 });
  const dialog = { showOpenDialog: cancelled, showSaveDialog: cancelled, showMessageBox: cancelled, showMessageBoxSync: () => 0 };
  let finished = () => {};
  const quit = new Promise<void>((resolve) => { finished = resolve; });

  const app = Object.assign(new EventEmitter(), {
    isPackaged: false,
    getPath: () => profile,
    setPath() {},
    setName() {},
    getAppPath: () => folder,
    setActivationPolicy() {},
    setBadgeCount() {},
    setAboutPanelOptions() {},
    getVersion: () => "0.0.0",
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    quit() {
      let held = false;
      app.emit("before-quit", { preventDefault: () => { held = true; } });
      if (!held) finished();
    },
  });
  const windows: BrowserWindow[] = [];
  class BrowserWindow extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: "file:///index.html", framesInSubtree: [] },
      send: (name: string) => { sent.push(name); },
      setWindowOpenHandler() {},
      session: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {} },
    });
    constructor() {
      super();
      windows.push(this);
    }
    isDestroyed() { return false; }
    isVisible() { return false; }
    isFocused() { return false; }
    async loadFile() {}
  }
  class Tray extends EventEmitter {
    setToolTip() {}
    setContextMenu() {}
    destroy() {}
  }
  const powerMonitor = new EventEmitter();
  const refuse = () => { throw new Error("The test opens nothing outside the app"); };
  (globalThis as { desktopMainElectron?: unknown }).desktopMainElectron = {
    app, BrowserWindow, dialog,
    ipcMain: {
      handle(name: string, handler: Handler) {
        if (handlers.has(name)) throw new Error(`Attempted to register a second handler for '${name}'`);
        handlers.set(name, handler);
      },
    },
    shell: { openExternal: refuse, openPath: refuse, showItemInFolder: refuse },
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    powerMonitor, Tray,
    Menu: { buildFromTemplate: () => ({}) },
    nativeImage: { createFromPath: () => ({ setTemplateImage() {} }) },
    Notification: class { static isSupported() { return false; } },
  };

  // The bundle asks for "electron" by name; the folder it lies in answers with the stand-in.
  const stub = path.join(folder, "node_modules/electron");
  await mkdir(stub, { recursive: true });
  await writeFile(path.join(stub, "index.js"), "module.exports = globalThis.desktopMainElectron;");
  await symlink(path.resolve("node_modules/node-pty"), path.join(folder, "node_modules/node-pty"));
  const outfile = path.join(folder, "main.cjs");
  await build({
    entryPoints: ["src/desktop/main.ts"], outfile, bundle: true, platform: "node", format: "cjs", target: "node22",
    external: ["electron", "node-pty"], define: { "import.meta.url": "__reelsImportMetaUrl" },
    inject: ["scripts/import-meta-url-shim.mjs"], logLevel: "error",
  });
  createRequire(outfile)(outfile);
  const deadline = Date.now() + 20_000;
  while (!windows.length) {
    if (Date.now() > deadline) throw new Error("main.ts opened no window");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const window = windows[0]!, sender = window.webContents;
  const call = (senderFrame: unknown, name: string, args: unknown[]) => {
    const handler = handlers.get(`reels:${name}`);
    if (!handler) throw new Error(`No handler for ${name}`);
    return handler({ sender, senderFrame }, ...args);
  };
  return {
    folder, profile, window, sent, powerMonitor,
    /** A test replaces a function here to answer a dialog; every dialog is cancelled otherwise. */
    dialog: dialog as Record<DialogName, typeof cancelled>,
    channels: () => [...handlers.keys()].sort(),
    invoke: (name: string, ...args: unknown[]) => call(sender.mainFrame, name, args),
    /** From a frame inside the window, such as an embedded editor. */
    invokeFromSubframe: (name: string, ...args: unknown[]) => call({}, name, args),
    async stop() {
      app.quit();
      await quit;
      await rm(folder, { recursive: true, force: true });
    },
  };
}
