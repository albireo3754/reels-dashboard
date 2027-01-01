import { expect, test, type ElectronApplication } from "@playwright/test";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";
test("operations stays inside the dashboard and exposes action and history", async () => {
  const profile = await makeProfile();
  let app: ElectronApplication | undefined;
  try {
    app = await launchApp(profile);
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "대시보드", exact: true }).click();
    const panel = page.getByTestId("operations");
    await expect(panel.getByText("예시 데이터")).toBeVisible();
    await expect(panel.getByText("수정 요청문 복사")).toBeVisible();
    // The reason is readable before anything is opened, and only on the routine that failed.
    const failure = panel.locator(".ops-row .ops-failure");
    await expect(failure).toHaveCount(1);
    await expect(failure).toContainText(/실패 2회 연속.*timeout/);
    await expect(failure).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("operations.png") });
    await panel
      .getByRole("button", { name: /OpenBot/ })
      .first()
      .click();
    await expect(panel.getByText("테스트 작업")).toBeVisible();
    await panel.getByRole("button", { name: "전체 보기" }).click();
    await expect(panel.locator(".ops-row")).toHaveCount(6);
    await panel.locator(".ops-row").first().click();
    await expect(panel.getByText(/다음 예약/)).toBeVisible();
    await expect(panel.getByText("실패 기록 2건")).toBeVisible();
    await expect(panel.locator(".ops-failures li")).toHaveCount(2);
    await expect(panel.locator(".ops-failures li").first()).toContainText("timeout");
    await panel.screenshot({ path: test.info().outputPath("operations-detail.png") });
    await panel.evaluate((el) => { el.style.width = "400px"; });
    await expect.poll(() => panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await panel.screenshot({ path: test.info().outputPath("operations-narrow.png") });
    await panel.evaluate((el) => { el.style.removeProperty("width"); });
    await panel.getByRole("button", { name: "접기" }).click();
    await expect(panel.locator(".ops-roster")).toHaveCount(0);
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
