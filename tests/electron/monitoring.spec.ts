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
    await expect(graphs).toHaveCount(3);
    const blog = screen.getByRole("img", { name: /글 조회수 일별 추이/ });
    const follows = screen.getByRole("img", { name: /순 팔로우 일별 추이/ });
    const toggle = screen.locator("summary").filter({ hasText: "글 조회수" });
    await expect(blog).toBeVisible();
    await expect(follows).toBeVisible();
    await toggle.click();
    await expect(blog).toBeHidden();
    await expect(graphs).toHaveCount(2);
    await screen.getByRole("button", { name: "14일", exact: true }).click();
    await expect(screen.getByText("/ 14일", { exact: true }).last()).toBeVisible();
    await expect(blog).toBeHidden();
    await toggle.click();
    await expect(graphs).toHaveCount(3);
    await expect(screen.getByText("/ 14일", { exact: true })).toHaveCount(3);
    await follows.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(screen.getByRole("status")).toBeVisible();
    await screen.getByText("표로 보기").last().click();
    await expect(screen.locator("tbody tr:visible")).toHaveCount(14);
    // Exercise both layouts independently of the QA window size.
    const panels = screen.locator(".mon-panel");
    await screen.evaluate((el) => { el.style.width = "960px"; });
    await expect.poll(() => panels.evaluateAll(([a, b]) => a.getBoundingClientRect().top === b.getBoundingClientRect().top)).toBe(true);
    await screen.evaluate((el) => { el.style.width = "360px"; });
    await expect.poll(() => panels.evaluateAll(([a, b]) => a.getBoundingClientRect().top < b.getBoundingClientRect().top)).toBe(true);
    await expect.poll(() => screen.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await follows.scrollIntoViewIfNeeded();
    await expect(follows).toBeInViewport();
    await screen.evaluate((el) => { el.style.removeProperty("width"); });
    // The dashboard keeps the agents; the graph is not there.
    await page.getByRole("navigation", { name: "주요 메뉴" }).getByRole("button", { name: "대시보드", exact: true }).click();
    await expect(page.getByTestId("monitoring")).toHaveCount(0);
    await expect(page.getByTestId("operations")).toBeVisible();
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
