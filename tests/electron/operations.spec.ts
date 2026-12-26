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
    await panel
      .getByRole("button", { name: /OpenBot/ })
      .first()
      .click();
    await expect(panel.getByText("테스트 작업")).toBeVisible();
    await panel.getByRole("button", { name: "전체 보기" }).click();
    await expect(panel.locator(".ops-row")).toHaveCount(6);
    await panel.locator(".ops-row").first().click();
    await expect(panel.getByText(/다음 예약/)).toBeVisible();
    await panel.getByRole("button", { name: "접기" }).click();
    await expect(panel.locator(".ops-roster")).toHaveCount(0);
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
