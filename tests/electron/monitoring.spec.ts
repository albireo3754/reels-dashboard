import { expect, test, type ElectronApplication } from "@playwright/test";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";
test("monitoring is its own screen: one graph, a metric and range to pick, the same values as a table", async () => {
  const profile = await makeProfile();
  let app: ElectronApplication | undefined;
  try {
    app = await launchApp(profile);
    const page = await app.firstWindow();
    await page.getByRole("navigation", { name: "주요 메뉴" }).getByRole("button", { name: "모니터링", exact: true }).click();
    const screen = page.getByTestId("monitoring");
    await expect(screen.getByText("예시 데이터").first()).toBeVisible();
    await expect(screen.locator("svg[role=img]")).toHaveCount(1);
    await expect(screen.getByRole("button", { name: /글 조회수/ })).toHaveAttribute("aria-pressed", "true");
    await screen.getByRole("button", { name: /순 팔로우/ }).click();
    await expect(screen.getByRole("img", { name: /순 팔로우 일별 추이/ })).toBeVisible();
    await screen.getByRole("button", { name: "14일", exact: true }).click();
    await expect(screen.getByText("/ 14일")).toBeVisible();
    await screen.getByRole("img").focus();
    await page.keyboard.press("ArrowLeft");
    await expect(screen.getByRole("status")).toBeVisible();
    await screen.getByText("표로 보기").click();
    await expect(screen.locator("tbody tr")).toHaveCount(14);
    // The dashboard keeps the agents; the graph is not there.
    await page.getByRole("navigation", { name: "주요 메뉴" }).getByRole("button", { name: "대시보드", exact: true }).click();
    await expect(page.getByTestId("monitoring")).toHaveCount(0);
    await expect(page.getByTestId("operations")).toBeVisible();
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
