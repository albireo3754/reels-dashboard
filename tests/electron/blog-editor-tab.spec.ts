import { test, expect, type ElectronApplication, type Frame, type Page } from "@playwright/test";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { markupFixture } from "../fixtures/markup-editor";
import { cleanProfile, closeApp, launchApp, makeProfile, pressWorkbenchKey } from "./helpers";
import { closeEditorTab, editorIframe, openBlogEditor, windowCount } from "./blog-editor-helpers";
import { chooseEditorMenu } from "../web/canonical-editor-helpers";
import { writeBlogCards } from "../fixtures/blog-cards";

const HELP_URL = "https://help.naver.com/service/5593/contents/15529?lang=ko";

async function writeProjects(profile: string, ids: string[]) {
  const projects = [];
  for (const id of ids) {
    const root = path.join(profile, id);
    await mkdir(root);
    projects.push({ id, title: `${id} project`, config: await markupFixture(root) });
  }
  await writeBlogCards(profile, projects);
  return projects;
}

const serverOrigin = (editor: Frame) => new URL(editor.url()).origin;
const leaveReloadMarker = (editor: Frame) => editor.evaluate(() => { (window as any).qaMarker = "kept"; });
const reloadMarker = (editor: Frame) => editor.evaluate(() => (window as any).qaMarker);

const failSavesIn = (folder: string) => chmod(folder, 0o555);
const allowSavesIn = (folder: string) => chmod(folder, 0o755);
const askToClose = (main: Page, projectId: string) =>
  main.evaluate((id) => window.reels!.blog!.closeCanonical!(id), projectId);

const launchHiddenWithDialogBranches = (profile: string) =>
  launchApp(profile, true, { REELS_QA_STUBBED_DIALOGS: "1" });

const UNTRUSTED_SENDER_REFUSED = { ok: false, value: "Untrusted IPC sender" };

function invokeMainHandlerAsSender(app: ElectronApplication, channel: string, senderFrameName: "editor" | "main") {
  return app.evaluate(async ({ BrowserWindow, ipcMain }, { channel, senderFrameName }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("/dist/index.html"))!;
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, (event: unknown) => Promise<unknown>> })._invokeHandlers;
    const handler = handlers?.get(`reels:${channel}`);
    if (!handler) throw new Error("ipcMain invoke handler map unavailable");
    const senderFrame =
      senderFrameName === "main"
        ? win.webContents.mainFrame
        : win.webContents.mainFrame.framesInSubtree.find((f) => f.url.includes("/?blogEditor=1"));
    if (!senderFrame) throw new Error("editor frame missing");
    try {
      return { ok: true, value: JSON.stringify(await handler({ sender: win.webContents, senderFrame })) };
    } catch (error) {
      return { ok: false, value: String((error as Error).message) };
    }
  }, { channel, senderFrameName });
}

async function expectIsolatedFromDashboard(editor: Frame) {
  expect(
    await editor.evaluate(() => [typeof (window as any).reels, typeof (window as any).require, typeof (window as any).process, window.top === window]),
  ).toEqual(["undefined", "undefined", "undefined", false]);
  expect(await editor.evaluate(() => { try { return String(window.top!.location.href); } catch { return "blocked"; } })).toBe("blocked");
}

test("blog projects open as tabs inside the blog workspace, keep edits across menus and close", async ({}, testInfo) => {
  const profile = await makeProfile();
  let app;
  try {
    const projects = await writeProjects(profile, ["first", "second"]);
    app = await launchApp(profile);
    const main = await app.firstWindow();
    const windows = await windowCount(app);
    await main.getByRole("button", { name: "블로그", exact: true }).click();
    const card = (id: string) => main.getByRole("article", { name: `${id} project`, exact: true });

    const first = await openBlogEditor(app, main, "first", card("first"));
    await expect(main.getByRole("tab", { name: "first project", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(editorIframe(main, "first")).toHaveAttribute("title", "first project 스마트에디터");
    await expect(editorIframe(main, "first")).toHaveAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-modals allow-popups");
    expect(new URL(first.url()).pathname + new URL(first.url()).search).toBe("/?blogEditor=1");

    await expectIsolatedFromDashboard(first);
    expect(await main.evaluate(() => typeof window.reels!.blog!.closeCanonical)).toBe("function");
    expect(await invokeMainHandlerAsSender(app, "blog:canonicalProjects", "main")).toEqual({ ok: true, value: JSON.stringify(projects.map(({ id, title }) => ({ id, title, published: false }))) });
    expect(await invokeMainHandlerAsSender(app, "blog:canonicalProjects", "editor")).toEqual(UNTRUSTED_SENDER_REFUSED);
    expect(await invokeMainHandlerAsSender(app, "loadDashboard", "editor")).toEqual(UNTRUSTED_SENDER_REFUSED);

    await leaveReloadMarker(first);
    const manuscript = first.frameLocator('iframe[title="정본 본문 편집"]');
    await manuscript.locator('[data-tid="P2"]').fill("Edited inside the tab");
    await main.getByRole("button", { name: "대시보드", exact: true }).click();
    await expect(editorIframe(main, "first")).toBeHidden();
    await main.getByRole("button", { name: "블로그", exact: true }).click();
    await expect(editorIframe(main, "first")).toBeVisible();
    expect(await reloadMarker(first)).toBe("kept");
    await expect(manuscript.locator('[data-tid="P2"]')).toHaveText("Edited inside the tab");
    await expect(first.locator("#ce-save-status")).toContainText("✓ 저장 완료", { timeout: 15000 });
    await expect.poll(() => readFile(projects[0].config.canon, "utf8")).toContain("Edited inside the tab");

    const second = await openBlogEditor(app, main, "second", card("second"));
    expect(serverOrigin(second)).not.toBe(serverOrigin(first));
    await expect(editorIframe(main, "first")).toBeHidden();
    await expect(second.frameLocator('iframe[title="정본 본문 편집"]').locator('[data-tid="P2"]')).toHaveText("Second line");
    await main.getByRole("tab", { name: "first project", exact: true }).click();
    await expect(editorIframe(main, "first")).toBeVisible();
    await expect(editorIframe(main, "second")).toBeHidden();
    const reopenFromProjectList = async (id: string) => {
      await main.getByRole("tab", { name: "프로젝트", exact: true }).click();
      await card(id).getByRole("button", { name: "프로젝트 열기", exact: true }).click();
    };
    await reopenFromProjectList("first");
    await expect(editorIframe(main, "first")).toBeVisible();
    await expect(main.locator("iframe.blog-editor-frame")).toHaveCount(2);
    expect(await reloadMarker(first)).toBe("kept");
    await main.screenshot({ path: testInfo.outputPath("blog-editor-tab.png") });

    await closeEditorTab(main, "second project");
    await expect(main.locator("iframe.blog-editor-frame")).toHaveCount(1);
    await expect(editorIframe(main, "first")).toBeVisible();
    await closeEditorTab(main, "first project");
    await expect(main.locator("iframe.blog-editor-frame")).toHaveCount(0);
    await expect(card("first")).toBeVisible();
    expect(await windowCount(app)).toBe(windows);
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});

test("embedded editor keeps its navigation, popup and permission limits", async () => {
  const profile = await makeProfile();
  let app;
  try {
    await writeProjects(profile, ["only"]);
    app = await launchApp(profile);
    await app.evaluate(({ shell }) => {
      (globalThis as any).qaOpened = [];
      shell.openExternal = async (url: string) => { (globalThis as any).qaOpened.push(url); };
    });
    const externallyOpenedUrls = () => app!.evaluate(() => (globalThis as any).qaOpened as string[]);
    const main = await app.firstWindow();
    await main.getByRole("button", { name: "블로그", exact: true }).click();
    const windows = await windowCount(app);
    const editor = await openBlogEditor(app, main, "only");
    await leaveReloadMarker(editor);

    const scriptedPopup = await editor.evaluate(() => window.open("https://example.com/from-script"));
    expect(scriptedPopup).toBeNull();
    await editor.locator("#ce-save-status").click();
    const scriptedPopupWhileFocused = await editor.evaluate(() => window.open("https://example.com/focused", "_blank", "noreferrer"));
    expect(scriptedPopupWhileFocused).toBeNull();
    await chooseEditorMenu(editor, "스티커 (0)");
    await editor.getByText("네이버에서 기본 스티커 넣는 방법", { exact: true }).click();
    await editor.getByRole("link", { name: "네이버 공식 스티커 첨부 안내 ↗" }).click();
    await expect.poll(externallyOpenedUrls).toEqual([HELP_URL]);
    expect(await windowCount(app)).toBe(windows);

    const tryToLeaveEditorServer = () => editor.evaluate(() => { location.href = "https://example.com/away"; });
    const tryToMoveDashboard = () =>
      editor.evaluate(() => { try { window.top!.location.href = "https://example.com/top"; return "moved"; } catch { return "blocked"; } });
    await tryToLeaveEditorServer();
    await main.waitForTimeout(500);
    expect(new URL(editor.url()).pathname).toBe("/");
    expect(await reloadMarker(editor)).toBe("kept");
    expect(await tryToMoveDashboard()).toBe("blocked");
    expect(main.url()).toMatch(/\/dist\/index\.html/);

    const notificationPermission = await editor.evaluate(async () => (await navigator.permissions.query({ name: "notifications" as PermissionName })).state);
    expect(notificationPermission).toBe("denied");
    const clipboardRead = await editor.evaluate(() => navigator.clipboard.readText().then(() => "read", () => "refused"));
    expect(clipboardRead).toBe("refused");
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});

test("closing a tab with changes not in the file reports them; background QA proceeds without a dialog", async () => {
  const profile = await makeProfile();
  let app;
  const root = path.join(profile, "only");
  try {
    const [project] = await writeProjects(profile, ["only"]);
    app = await launchApp(profile);
    await app.evaluate(({ dialog }) => {
      (globalThis as any).qaDialogs = 0;
      const original = dialog.showMessageBoxSync;
      dialog.showMessageBoxSync = ((...args: Parameters<typeof original>) => { (globalThis as any).qaDialogs++; return original(...args); }) as typeof original;
    });
    const main = await app.firstWindow();
    await main.getByRole("button", { name: "블로그", exact: true }).click();
    const editor = await openBlogEditor(app, main, "only");
    expect(await askToClose(main, "only")).toEqual({ close: true, unsaved: false });

    await failSavesIn(root);
    await editor.frameLocator('iframe[title="정본 본문 편집"]').locator('[data-tid="P2"]').fill("Not in the file yet");
    await expect(editor.locator("#ce-save-status")).toContainText("저장 실패", { timeout: 15000 });
    expect(await askToClose(main, "only")).toEqual({ close: true, unsaved: true });
    expect(await app.evaluate(() => (globalThis as any).qaDialogs)).toBe(0);
    await expect(editorIframe(main, "only")).toBeVisible();

    await allowSavesIn(root);
    await editor.getByRole("button", { name: "정본 저장", exact: true }).click();
    await expect(editor.locator("#ce-save-status")).toContainText("✓ 저장 완료", { timeout: 15000 });
    expect(await readFile(project.config.canon, "utf8")).toContain("Not in the file yet");
    expect(await askToClose(main, "only")).toEqual({ close: true, unsaved: false });
    await closeEditorTab(main, "only project");
  } finally {
    await allowSavesIn(root).catch(() => {});
    await closeApp(app);
    await cleanProfile(profile);
  }
});

test("dev mode: the terminal panel opens over the blog tab and the editor shrinks above it", async ({}, testInfo) => {
  const profile = await makeProfile();
  let app;
  try {
    await writeProjects(profile, ["only"]);
    app = await launchApp(profile, true, { REELS_DEV_MODE: "1" });
    const main = await app.firstWindow();
    await main.getByRole("button", { name: "블로그", exact: true }).click();
    const editor = await openBlogEditor(app, main, "only");
    const iframe = editorIframe(main, "only");
    const drawer = main.getByRole("region", { name: "터미널", exact: true });
    await expect(drawer).toBeHidden();
    const closedHeight = (await iframe.boundingBox())!.height;

    const manuscriptLine = editor.frameLocator('iframe[title="정본 본문 편집"]').locator('[data-tid="P2"]');
    const toggleTerminalWithCmdN = (electronApp: ElectronApplication) => pressWorkbenchKey(electronApp, "n");
    const editorAboveTerminal = async () => {
      const frame = (await iframe.boundingBox())!, panel = (await drawer.boundingBox())!;
      return { fits: frame.y + frame.height <= panel.y + 1, height: frame.height };
    };

    await manuscriptLine.click();
    await toggleTerminalWithCmdN(app);
    await expect(drawer).toBeVisible();
    await expect(iframe).toBeVisible();
    await expect.poll(async () => (await editorAboveTerminal()).fits).toBe(true);
    expect((await iframe.boundingBox())!.height).toBeLessThan(closedHeight);
    await main.screenshot({ path: testInfo.outputPath("blog-editor-terminal.png") });

    await manuscriptLine.fill("Saved with Cmd+S");
    await manuscriptLine.press("Meta+s");
    await expect(editor.locator("#ce-save-status")).toContainText("✓ 저장 완료", { timeout: 15000 });

    const heightWithTerminalOpen = (await iframe.boundingBox())!.height;
    await toggleTerminalWithCmdN(app);
    await expect(drawer).toHaveAttribute("data-drawer-state", "folded");
    await expect.poll(async () => {
      const { fits, height } = await editorAboveTerminal();
      return fits && height > heightWithTerminalOpen;
    }).toBe(true);
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});

test("stubbed real dialogs: 계속 편집 keeps the tab and the window, and the next attempt asks again; 그래도 닫기 closes", async () => {
  const profile = await makeProfile();
  let app;
  const root = path.join(profile, "only");
  try {
    await writeProjects(profile, ["only"]);
    const CLOSE_ANYWAY = 0;
    const KEEP_EDITING = 1;
    app = await launchHiddenWithDialogBranches(profile);
    const qaApp: ElectronApplication = app;
    await app.evaluate(({ dialog }, initialChoice) => {
      const qa = globalThis as any;
      qa.qaChoice = initialChoice;
      qa.qaDialogs = [];
      dialog.showMessageBoxSync = ((...args: any[]) => {
        const options = args.length > 1 ? args[1] : args[0];
        qa.qaDialogs.push(`${options.message}|${options.buttons.join("/")}`);
        return qa.qaChoice;
      }) as typeof dialog.showMessageBoxSync;
    }, KEEP_EDITING);
    const dialogs = () => qaApp.evaluate(() => (globalThis as any).qaDialogs as string[]);
    const choose = (choice: number) => qaApp.evaluate((_e, choice) => { (globalThis as any).qaChoice = choice; }, choice);
    const EDITOR_DIALOG = "아직 파일에 저장되지 않은 변경이 있어요.|그래도 닫기/계속 편집";
    const main = await app.firstWindow();
    await main.getByRole("button", { name: "블로그", exact: true }).click();
    const editor = await openBlogEditor(app, main, "only");

    const clickTabClose = () => main.getByRole("button", { name: "only project 탭 닫기", exact: true }).click();

    expect(await askToClose(main, "only")).toEqual({ close: true, unsaved: false });
    expect(await dialogs()).toEqual([]);

    await failSavesIn(root);
    await editor.frameLocator('iframe[title="정본 본문 편집"]').locator('[data-tid="P2"]').fill("Still unsaved");
    await expect(editor.locator("#ce-save-status")).toContainText("저장 실패", { timeout: 15000 });

    await clickTabClose();
    await expect.poll(dialogs).toEqual([EDITOR_DIALOG]);
    await expect(editorIframe(main, "only")).toBeVisible();

    const closeWindow = () => qaApp.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith("/dist/index.html"))!.close();
    });
    for (const dialogsAskedSoFar of [2, 3]) {
      await closeWindow();
      await expect.poll(async () => (await dialogs()).length).toBe(dialogsAskedSoFar);
      expect((await dialogs()).at(-1)).toBe(EDITOR_DIALOG);
      await main.waitForTimeout(300);
      expect(await windowCount(app)).toBe(1);
      await expect(editorIframe(main, "only")).toBeVisible();
    }

    await choose(CLOSE_ANYWAY);
    await clickTabClose();
    await expect(main.getByRole("tab", { name: "only project", exact: true })).toHaveCount(0);
    expect(await dialogs()).toEqual([EDITOR_DIALOG, EDITOR_DIALOG, EDITOR_DIALOG, EDITOR_DIALOG]);

    await allowSavesIn(root);
    const GENERAL_DIALOG = "저장하지 않은 변경이 있어요.|그래도 닫기/계속 편집";
    const registerUnsavedChangesOfAnotherScreen = () =>
      main.evaluate(() => addEventListener("beforeunload", (e) => { e.preventDefault(); e.returnValue = ""; }));
    await registerUnsavedChangesOfAnotherScreen();
    await choose(KEEP_EDITING);
    await openBlogEditor(app, main, "only");
    await closeWindow();
    await expect.poll(async () => (await dialogs()).at(-1)).toBe(GENERAL_DIALOG);
    expect(await dialogs()).toHaveLength(5);
    await closeEditorTab(main, "only project");
    await main.getByRole("tab", { name: "프로젝트", exact: true }).click();
    await closeWindow();
    await expect.poll(async () => (await dialogs()).length).toBe(6);
    expect((await dialogs()).at(-1)).toBe(GENERAL_DIALOG);
    await main.waitForTimeout(300);
    expect(await windowCount(app)).toBe(1);
  } finally {
    await allowSavesIn(root).catch(() => {});
    await closeApp(app);
    await cleanProfile(profile);
  }
});

test("a changed connection opens with the new config once its tabs are closed (old server stopped)", async () => {
  const profile = await makeProfile();
  let app;
  try {
    const [project] = await writeProjects(profile, ["only"]);
    app = await launchApp(profile);
    const main = await app.firstWindow();
    await main.getByRole("button", { name: "블로그", exact: true }).click();
    const old = await openBlogEditor(app, main, "only");
    const oldOrigin = serverOrigin(old);

    const connectProjectToAnotherManuscript = async () => {
      const moved = path.join(profile, "moved");
      await mkdir(moved);
      const config = await markupFixture(moved);
      await writeFile(config.canon, (await readFile(config.canon, "utf8")).replace("Second line", "New connection line"));
      await writeBlogCards(profile, [{ ...project, config }]);
    };
    await connectProjectToAnotherManuscript();

    await main.getByRole("tab", { name: "프로젝트", exact: true }).click();
    await main.getByRole("button", { name: "프로젝트 열기", exact: true }).click();
    await expect(main.getByRole("alert")).toContainText("프로젝트 연결이 변경됐어요");
    await expect(main.locator("iframe.blog-editor-frame")).toHaveCount(1);

    await closeEditorTab(main, "only project");
    const oldServerState = () => fetch(oldOrigin + "/api/blog/document").then(() => "up", () => "down");
    const pagehideGraceTimeout = 15000;
    await expect.poll(oldServerState, { timeout: pagehideGraceTimeout }).toBe("down");

    const fresh = await openBlogEditor(app, main, "only");
    expect(serverOrigin(fresh)).not.toBe(oldOrigin);
    await expect(fresh.frameLocator('iframe[title="정본 본문 편집"]').locator('[data-tid="P2"]')).toHaveText("New connection line");
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
