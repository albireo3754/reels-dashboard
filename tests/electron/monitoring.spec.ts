import { expect, test, type ElectronApplication } from "@playwright/test";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";
test("monitoring is its own screen: independent panels share a range and keep their own tables", async () => {
  const profile = await makeProfile();
  let app: ElectronApplication | undefined;
  try {
    app = await launchApp(profile);
    const page = await app.firstWindow();
    await page.getByRole("navigation", { name: "주요 메뉴" }).getByRole("button", { name: "모니터링", exact: true }).click();
    const screen = page.getByTestId("monitoring");
    await expect(screen.getByText("예시 데이터").first()).toBeVisible();
    const graphs = screen.getByRole("img");
    await expect(graphs).toHaveCount(7);
    const macBookWindow = { width: 1512, height: 916 };
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), macBookWindow);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(macBookWindow.width);
    const everyPanelInView = () =>
      screen.locator(".mon-panel").evaluateAll((all) => all.every((p) => p.getBoundingClientRect().bottom <= innerHeight));
    await expect.poll(everyPanelInView).toBe(true);
    const statsBesideGraph = () =>
      screen.locator(".mon-body").evaluateAll((all) =>
        all.every((b) => b.querySelector(".mon-stats")!.getBoundingClientRect().left >= b.querySelector(".mon-graph")!.getBoundingClientRect().right));
    expect(await statsBesideGraph()).toBe(true);
    await page.screenshot({ path: test.info().outputPath("monitoring.png") });
    const place = screen.locator(".mon-panel").filter({ hasText: "지도 유입" });
    await place.getByText("글별로 보기").click();
    const firstPost = place.getByRole("button", { name: /첫 번째 식당 글/ });
    await firstPost.click();
    await expect(firstPost).toHaveAttribute("aria-pressed", "true");
    await expect(place.locator("summary em")).toHaveText("[예시 전집] 첫 번째 식당 글");
    await page.screenshot({ path: test.info().outputPath("monitoring-post.png") });
    await firstPost.click();
    await expect(place.locator("summary em")).toHaveCount(0);
    await place.getByText("글별로 보기").click();
    const blog = screen.getByRole("img", { name: /글 조회수 일별 추이/ });
    const follows = screen.getByRole("img", { name: /순 팔로우 일별 추이/ });
    const toggle = screen.locator("summary").filter({ hasText: "글 조회수" });
    await expect(blog).toBeVisible();
    await expect(follows).toBeVisible();
    await toggle.click();
    await expect(blog).toBeHidden();
    await expect(graphs).toHaveCount(6);
    await screen.getByRole("button", { name: "14일", exact: true }).click();
    await expect(screen.getByText("/ 14일", { exact: true }).last()).toBeVisible();
    await expect(blog).toBeHidden();
    await toggle.click();
    await expect(graphs).toHaveCount(7);
    await expect(screen.getByText("/ 14일", { exact: true })).toHaveCount(7);
    await follows.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(screen.getByRole("status")).toBeVisible();
    await screen.getByText("표로 보기").last().click();
    await expect(screen.locator("tbody tr:visible")).toHaveCount(14);
    const panels = screen.locator(".mon-panel");
    const forceScreenWidth = (width: string) => screen.evaluate((el, width) => { el.style.width = width; }, width);
    const sideBySideWidth = "960px", stackedWidth = "360px";
    await forceScreenWidth(sideBySideWidth);
    await expect.poll(() => panels.evaluateAll(([a, b]) => a.getBoundingClientRect().top === b.getBoundingClientRect().top)).toBe(true);
    await forceScreenWidth(stackedWidth);
    await expect.poll(() => panels.evaluateAll(([a, b]) => a.getBoundingClientRect().top < b.getBoundingClientRect().top)).toBe(true);
    await expect.poll(() => screen.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await follows.scrollIntoViewIfNeeded();
    await expect(follows).toBeInViewport();
    await screen.evaluate((el) => { el.style.removeProperty("width"); });
    await page.getByRole("navigation", { name: "주요 메뉴" }).getByRole("button", { name: "대시보드", exact: true }).click();
    await expect(page.getByTestId("monitoring")).toHaveCount(0);
    await expect(page.getByTestId("operations")).toBeVisible();
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
