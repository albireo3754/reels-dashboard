import { expect, test, type ElectronApplication } from "@playwright/test";
import { makeProfile, launchApp, closeApp, cleanProfile } from "./helpers";

async function simulatePairedMac(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("reels:muse:paired");
    ipcMain.removeHandler("reels:muse:send");
    ipcMain.handle("reels:muse:paired", () => true);
    ipcMain.handle("reels:muse:send", async (event, text, id) => {
      event.sender.send("muse:reply", { id, text: "중간" });
      await new Promise((resolve) =>
        ipcMain.once("test:muse:finish", resolve),
      );
      return { status: "complete", reply: "답변 " + text };
    });
  });
}

test("Muse shows pairing help, streams replies and retains this window's conversation", async () => {
  test.skip(process.platform !== "darwin");
  const profile = await makeProfile();
  let app;
  try {
    app = await launchApp(profile, false);
    const page = await app.firstWindow();
    const open = page.getByRole("button", { name: "Muse 채팅" });
    await open.click();
    const dialog = page.getByRole("dialog", { name: "Muse 채팅" });
    await expect(dialog.getByText("muse-client pair")).toBeVisible();
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await simulatePairedMac(app);
    await dialog.getByRole("button", { name: "등록 다시 확인" }).click();
    const input = dialog.getByRole("textbox");
    await input.fill("테스트");
    await input.press("Shift+Enter");
    await expect(input).toHaveValue("테스트\n");
    await input.press("Enter");
    await expect(dialog.getByText("중간")).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      ipcMain.emit("test:muse:finish");
    });
    await expect(dialog.getByText("답변 테스트")).toBeVisible();
    await expect(dialog.getByText("중간")).toHaveCount(0);
    await input.press("Escape");
    await expect(dialog).not.toBeVisible();
    await open.click();
    await expect(dialog.getByText("답변 테스트")).toBeVisible();
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
