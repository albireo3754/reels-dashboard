import { expect, test } from "@playwright/test";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";

test("an unpackaged build is labelled Dev without moving its app data", async () => {
  const qaProfile = await makeProfile();
  const app = await launchApp(qaProfile, true);
  try {
    const page = await app.firstWindow();
    const info = await app.evaluate(({ app, BrowserWindow }) => ({
      packaged: app.isPackaged,
      name: app.getName(),
      userData: app.getPath("userData"),
      title: BrowserWindow.getAllWindows()[0]!.getTitle(),
    }));
    test.skip(info.packaged, "Packaged executables keep the plain product name.");
    expect(info.name).toBe("Reels Dashboard Dev");
    expect(info.userData).toBe(qaProfile);
    const badge = page.locator(".dev-build-badge");
    await expect(badge).toHaveText("DEV");
    await expect(page).toHaveTitle(/ Dev$/);
    expect(info.title).toMatch(/Reels Dashboard/);
  } finally {
    await closeApp(app);
    await cleanProfile(qaProfile);
  }
});
