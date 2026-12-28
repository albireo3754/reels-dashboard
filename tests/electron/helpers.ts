import {
  _electron,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { dirname, join, resolve } from "node:path";

export async function makeProfile(): Promise<string> {
  return mkdtemp(join(tmpdir(), "reels-electron-qa-"));
}

let qaZdotdir: string | undefined;
function suppressZshNewUserPrompt(zdotdir: string) {
  writeFileSync(join(zdotdir, ".zshenv"), "");
}
function zdotdirWithoutDeveloperProfile(): string {
  if (!qaZdotdir) {
    const dir = mkdtempSync(join(tmpdir(), "reels-electron-qa-zsh-"));
    suppressZshNewUserPrompt(dir);
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    qaZdotdir = dir;
  }
  return qaZdotdir;
}

const mcpPorts = new Map<string, number>();
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}
async function mcpPortKeptAcrossRelaunches(profile: string): Promise<number> {
  const port = mcpPorts.get(profile) ?? (await freePort());
  mcpPorts.set(profile, port);
  return port;
}
export const mcpUrl = (profile: string) => `http://127.0.0.1:${mcpPorts.get(profile)}/mcp`;
export function mcpTransport(profile: string) {
  if (!mcpPorts.has(profile)) throw new Error("launchApp(profile) must run before mcpTransport");
  return new StreamableHTTPClientTransport(new URL(mcpUrl(profile)));
}

export async function launchApp(
  profile: string,
  demo = true,
  envOverrides: Record<string, string | undefined> = {},
): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  const keysPointingAtUsersWorkflowServer = [
    "REELS_WORKFLOW_URL",
    "REELS_WORKFLOW_PORT",
    "REELS_WORKFLOW_DATA",
  ];
  for (const [key, value] of Object.entries(process.env)) {
    if (
      typeof value === "string" &&
      key !== "ELECTRON_RUN_AS_NODE" &&
      !keysPointingAtUsersWorkflowServer.includes(key)
    )
      env[key] = value;
  }
  const embedsWorkflowServer = envOverrides.REELS_WORKFLOW_URL === undefined;
  if (embedsWorkflowServer) {
    env.REELS_WORKFLOW_PORT = "0";
    env.REELS_WORKFLOW_DATA = join(profile, "workflow-data");
  }
  env.REELS_BACKGROUND_QA =
    process.env.REELS_ELECTRON_HEADED === "1" ? "0" : "1";
  env.REELS_USER_DATA = profile;
  env.REELS_NOTES_AUTOMATION_DISABLED = "1";
  env.REELS_MCP_PORT = String(await mcpPortKeptAcrossRelaunches(profile));
  env.REELS_DEMO = demo ? "1" : "0";
  const terminalIsolatedFromUser = {
    REELS_TERMINAL_BACKEND: "direct",
    ZDOTDIR: zdotdirWithoutDeveloperProfile(),
  };
  Object.assign(env, terminalIsolatedFromUser);
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const executablePath = process.env.REELS_ELECTRON_EXECUTABLE;
  return _electron.launch({
    ...(executablePath
      ? { executablePath, args: [] }
      : { args: [resolve(".")] }),
    cwd: resolve("."),
    env,
    timeout: 30_000,
  });
}

export type SharedApp = {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly profile: string;
};

async function resetWorkbenchAndRenderer(app: ElectronApplication, page: Page) {
  await page.evaluate(async () => {
    const workbench = window.reels?.workbench;
    if (!workbench) return;
    for (const session of (await workbench.state()).sessions)
      await workbench.close(session.id);
  });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setSize(1600, 1000);
  });
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.reload();
}

export function useSharedApp(
  envOverrides: Record<string, string | undefined> = {},
): SharedApp {
  let current: { app: ElectronApplication; page: Page; profile: string } | undefined;
  const get = () => {
    if (!current) throw new Error("The shared app is only available inside a test.");
    return current;
  };
  test.beforeAll(async () => {
    const profile = await makeProfile();
    const app = await launchApp(profile, true, envOverrides);
    current = { app, profile, page: await app.firstWindow() };
  });
  test.beforeEach(async () => {
    const { app, page } = get();
    await resetWorkbenchAndRenderer(app, page);
  });
  test.afterAll(async () => {
    await closeApp(current?.app);
    if (current) await cleanProfile(current.profile);
    current = undefined;
  });
  return {
    get app() {
      return get().app;
    },
    get page() {
      return get().page;
    },
    get profile() {
      return get().profile;
    },
  };
}

export async function closeApp(
  app: ElectronApplication | undefined,
): Promise<void> {
  if (app) await app.close();
}

export async function pressWorkbenchKey(
  app: ElectronApplication,
  key: string,
  modifiers: readonly ("meta" | "shift" | "control" | "alt")[] = ["meta"],
) {
  await app.evaluate(({ BrowserWindow }, { keyCode, modifiers }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => {
      const url = candidate.webContents.getURL();
      return (
        url.startsWith("file:") &&
        new URL(url).pathname.endsWith("/dist/index.html")
      );
    });
    if (!window)
      throw new Error("The app's trusted renderer window is unavailable.");
    const triggerBeforeInputEvent = (type: "keyDown" | "keyUp") =>
      window.webContents.sendInputEvent({ type, keyCode, modifiers });
    triggerBeforeInputEvent("keyDown");
    triggerBeforeInputEvent("keyUp");
  }, { keyCode: key.toUpperCase(), modifiers: [...modifiers] });
}

export async function cleanProfile(profile: string): Promise<void> {
  await rm(profile, { recursive: true, force: true });
}

export function editorRuntime(): string {
  return process.env.REELS_ELECTRON_EXECUTABLE
    ? resolve(
        dirname(process.env.REELS_ELECTRON_EXECUTABLE),
        "../Resources/editor-runtime",
      )
    : resolve("native/editor-engine/.build/runtime");
}

export const boardCardMedia = (page: Page, title: string) =>
  page.getByRole("button", { name: title + " 미디어 보기" });
export const bringBoardCardOnScreen = (page: Page, title: string) =>
  boardCardMedia(page, title).scrollIntoViewIfNeeded();
