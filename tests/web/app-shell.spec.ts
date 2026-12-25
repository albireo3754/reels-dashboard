import { expect, test, type Page } from "@playwright/test";
import type { Dashboard } from "../../src/domain/content/project";
import type { EditorProject } from "../../src/domain/editing/editor";
import type { DashboardBridge } from "../../src/middleware/ipc/contract";

/** What the shell itself promises, whichever file draws a screen: menu, order, lifetime and its own bridge calls. */
type Shell = { calls: string[]; changeDashboard(value: Dashboard): void; openProject(project: EditorProject): void; bridge: DashboardBridge };
const open = async (page: Page, mode: "demo" | "desktop" | "web") => {
  await page.clock.install({ time: new Date("2026-11-16T01:00:00Z") });
  await page.goto(`/tests/web/fixtures/app-shell.html?mode=${mode}`);
  await expect(page.locator(".project-grid")).toBeVisible();
};
const calls = (page: Page) => page.evaluate(() => [...(window as unknown as { appShell: Shell }).appShell.calls]);
const menu = (page: Page, name: string) => page.locator(".sidebar").getByRole("button", { name, exact: true });
const go = (page: Page, name: string) =>
  (name === "설정" ? page.getByRole("button", { name, exact: true }).first() : menu(page, name)).click();
/** The direct children of the page column, without the banner and the heading. */
const outline = (page: Page) =>
  page.locator("main").evaluate((main) =>
    [...main.children]
      .filter((el) => !el.matches(".demo-banner, .page-heading"))
      .map((el) => `${el.className.split(" ").at(-1) || el.tagName.toLowerCase()}${(el as HTMLElement).hidden ? " (hidden)" : ""}`)
      .join(", "),
  );

const shared = ["대시보드", "촬영 보관함", "영상 편집", "카드뉴스 릴스", "블로그", "내보내기"];
for (const [mode, labels] of [
  ["web", shared],
  ["demo", ["대시보드", "캘린더", "Instagram 인사이트", ...shared.slice(1)]],
  ["desktop", ["대시보드", "캘린더", "Instagram 인사이트", ...shared.slice(1), "실행 로그", "쇼츠"]],
] as const)
  test(`the ${mode} menu lists the screens its bridge supports`, async ({ page }) => {
    await open(page, mode);
    const buttons = page.locator(".sidebar nav button");
    await expect(buttons).toHaveCount(labels.length);
    expect(await buttons.evaluateAll((all) => all.map((el) => el.getAttribute("aria-label")))).toEqual(labels);
  });

test("every screen keeps its place around the terminal and the hidden editors", async ({ page }) => {
  await open(page, "desktop");
  const hidden = "div (hidden), div (hidden), div (hidden)";
  const drawer = "dev-workspace (hidden)";
  for (const [name, expected] of [
    ["대시보드", `meeting-panel, now-making, briefing-line, weekly-goals, topic-selection, autopilot-today, content-section, ${drawer}, ${hidden}`],
    ["캘린더", `${drawer}, ${hidden}, publication-calendar`],
    ["Instagram 인사이트", `${drawer}, ${hidden}, instagram-insights`],
    ["촬영 보관함", `connection-strip, library-controls, ui-section, empty, ${drawer}, ${hidden}`],
    ["영상 편집", `${drawer}, div, div (hidden), div (hidden)`],
    ["카드뉴스 릴스", `${drawer}, div (hidden), div, div (hidden)`],
    ["블로그", `${drawer}, div (hidden), div (hidden), div`],
    ["내보내기", `${drawer}, ${hidden}, transfer-types, ui-section, ui-section`],
    ["실행 로그", `${drawer}, ${hidden}, execution-logs`],
    ["쇼츠", `shorts-references, pipeline-panel, ${drawer}, ${hidden}`],
    ["설정", `settings-section, ${drawer}, ${hidden}, settings-section, settings-section`],
  ]) {
    await go(page, name);
    await expect.poll(() => outline(page), { message: name }).toBe(expected);
  }
});

test("editor, card news and blog stay mounted; the other screens start over", async ({ page }) => {
  await open(page, "desktop");
  /** The page column holds the three kept screens in the only boxes without a class. */
  const keptScreens = page.locator("main > div:not([class]) > *:first-child");
  await expect(keptScreens).toHaveCount(3);
  type Marked = Element & { marked?: boolean };
  const calendar = page.locator(".publication-calendar");
  await keptScreens.evaluateAll((all: Marked[]) => all.forEach((el) => { el.marked = true; }));
  await go(page, "캘린더");
  await calendar.evaluate((el: Marked) => { el.marked = true; });
  for (const name of ["영상 편집", "카드뉴스 릴스", "블로그", "내보내기", "대시보드", "캘린더"]) await go(page, name);
  expect(await keptScreens.evaluateAll((all: Marked[]) => all.map((el) => el.marked === true))).toEqual([true, true, true]);
  expect(await calendar.evaluate((el: Marked) => el.marked === true)).toBe(false);
});

test("the briefing line of the dashboard and the settings section are one mounted reader", async ({ page }) => {
  await open(page, "desktop");
  const reads = async () => (await calls(page)).filter((call) => call === "mobileBriefing.status").length;
  await go(page, "설정");
  await expect(page.locator(".briefing-panel")).toBeVisible();
  expect(await reads()).toBe(1);
  await go(page, "내보내기");
  await go(page, "설정");
  await expect(page.locator(".briefing-panel")).toBeVisible();
  expect(await reads()).toBe(2);
});

test("the desktop shell reads its data once in order, then again for the loaded cards", async ({ page }) => {
  await open(page, "desktop");
  await expect.poll(async () => (await calls(page)).length).toBe(9);
  const derived = ["blog.canonicalProjects", "projects.progress", "editor.list"];
  expect(await calls(page)).toEqual(["mobileBriefing.status", ...derived, "loadDashboard", "request status", ...derived]);
});

const change = (page: Page, value: Dashboard) =>
  page.evaluate((next) => (window as unknown as { appShell: Shell }).appShell.changeDashboard(next), value);
const card = (id: string, title: string, extra = {}) =>
  ({ id, title, date: "2026-11-16", stage: "editing" as const, nextAction: "자막", publicURL: "", shared: false, ...extra });

test("a card is saved against the revision it was opened with, even after the app changed the cards", async ({ page }) => {
  await open(page, "desktop");
  const value: Dashboard = { schemaVersion: 1, updatedAt: "2026-11-16T01:00:00.000Z", projects: [card("a", "첫 카드")] };
  await change(page, value);
  await page.getByRole("button", { name: "첫 카드 수정", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "콘텐츠 기록" });
  await dialog.getByLabel("콘텐츠 제목").fill("  고친 제목  ");
  await change(page, { ...value, updatedAt: "2026-11-16T02:00:00.000Z" });
  const before = (await calls(page)).length;
  await dialog.getByRole("button", { name: "저장", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "콘텐츠 진행 상태를 저장했어요." })).toBeVisible();
  await expect(page.locator(".project-grid")).toContainText("고친 제목");
  const after = (await calls(page)).slice(before).filter((call) => !["projects.progress", "editor.list"].includes(call));
  expect(after.slice(0, 2)).toEqual(["saveDashboard 2026-11-16T01:00:00.000Z", "loadDashboard"]);
});

test("a topic decision is saved on the cards read just before it", async ({ page }) => {
  const saved = "2026-11-16T00:30:00.000Z";
  await page.addInitScript((value) => localStorage.setItem("reels-dashboard-demo-v1", JSON.stringify(value)), {
    schemaVersion: 1, updatedAt: saved,
    projects: [card("a", "이자카야", { pitches: [{
      id: "d1", channel: "instagram", title: "단골 간접체험", hookFamily: "현지인", coverHooks: ["단골들이 / 말 걸어요"], basedOn: [],
      source: "완성본", effort: "S", readiness: "ready", asks: [], decision: "proposed", updatedAt: saved,
    }] })],
  });
  await open(page, "desktop");
  const before = (await calls(page)).filter((call) => /Dashboard/.test(call)).length;
  await page.getByTestId("topic-selection").getByRole("button", { name: "선정", exact: true }).click();
  await expect(page.getByTestId("topic-selection").getByRole("button", { name: "선정 취소" })).toBeVisible();
  const own = (await calls(page)).filter((call) => /Dashboard/.test(call)).slice(before);
  expect(own).toEqual(["loadDashboard", `saveDashboard ${saved}`, "loadDashboard"]);
});

test("a manuscript and a recall run open in the blog screen", async ({ page }) => {
  await open(page, "desktop");
  await page.locator(".project-grid").getByRole("button", { name: "블로그 원고 열기" }).click();
  await expect(menu(page, "블로그")).toHaveAttribute("aria-current", "page");
  await expect(page.locator('iframe[data-blog-editor="demo-project-1"]')).toBeVisible();
  expect(await calls(page)).toContain("blog.openCanonical demo-project-1");
  await go(page, "대시보드");
  await page.locator(".project-grid").getByRole("button", { name: "기억 메모 열기" }).click();
  await expect(menu(page, "블로그")).toHaveAttribute("aria-current", "page");
});

test("a reel being made opens its work dialog, and its edit leads to the editor", async ({ page }) => {
  await open(page, "desktop");
  const id = await page.evaluate(async () => {
    const { bridge } = (window as unknown as { appShell: Shell }).appShell;
    return (await bridge.editor.fromPhotos({ groupID: "g", indexRunID: "r", assetID: "a" })).id;
  });
  const production = { schemaVersion: 1 as const, edits: [{ kind: "video" as const, id }], mergedIds: [], exports: [] };
  await change(page, { schemaVersion: 1, updatedAt: "2026-11-16T00:59:00.000Z", projects: [card("a", "축제 가게", { production, stage: "review" })] });
  await page.getByTestId("now-making").getByRole("button", { name: "축제 가게" }).click();
  const work = page.getByRole("dialog", { name: "축제 가게 릴스 작업" });
  await expect(work).toBeVisible();
  await work.getByRole("button", { name: "합성 영상 편집" }).click();
  await expect(work).toHaveCount(0);
  await expect(menu(page, "영상 편집")).toHaveAttribute("aria-current", "page");
});

test("a project the agent opens brings the editor forward", async ({ page }) => {
  await open(page, "desktop");
  await page.evaluate(async () => {
    const { bridge, openProject } = (window as unknown as { appShell: Shell }).appShell;
    openProject(await bridge.editor.fromPhotos({ groupID: "g", indexRunID: "r", assetID: "a" }));
  });
  await expect(menu(page, "영상 편집")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("main > div:not([class])").first().locator("video").first()).toBeVisible();
});

test("tidying the board starts an agent session and opens the terminal", async ({ page }) => {
  await open(page, "desktop");
  await expect(page.locator(".app-shell")).toHaveAttribute("data-terminal", "closed");
  await page.getByRole("button", { name: "프로젝트 정리", exact: true }).click();
  await expect(page.locator(".app-shell")).toHaveAttribute("data-terminal", "open");
  expect((await calls(page)).filter((call) => call.startsWith("workbench.start"))).toEqual(["workbench.start 프로젝트 정리"]);
});

test("the sync token does not outlive the settings screen, the address does", async ({ page }) => {
  await open(page, "desktop");
  await go(page, "설정");
  await page.getByLabel("동기화 주소").fill("https://example.com/api/snapshot");
  await page.getByLabel("인증 토큰").fill("synthetic");
  await go(page, "대시보드");
  await go(page, "설정");
  await expect(page.getByLabel("동기화 주소")).toHaveValue("https://example.com/api/snapshot");
  await expect(page.getByLabel("인증 토큰")).toHaveValue("");
});
