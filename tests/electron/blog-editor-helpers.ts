import { expect, type ElectronApplication, type Frame, type Locator, type Page } from "@playwright/test";

export const windowCount = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

export const editorIframe = (main: Page, projectId: string): Locator =>
  main.locator(`iframe.blog-editor-frame[data-blog-editor="${projectId}"]`);

const retryWhenClickIsDropped = (clickAndCheck: () => Promise<void>) =>
  expect(clickAndCheck).toPass({ timeout: 45_000 });

export async function openBlogEditor(
  app: ElectronApplication,
  main: Page,
  projectId: string,
  projectCard?: Locator,
): Promise<Frame> {
  const windowsBeforeOpening = await windowCount(app);
  const iframe = editorIframe(main, projectId);
  await retryWhenClickIsDropped(async () => {
    await main.getByRole("tab", { name: "프로젝트", exact: true }).click();
    await (projectCard ?? main).getByRole("button", { name: "프로젝트 열기", exact: true }).click();
    await expect(iframe).toBeVisible({ timeout: 10_000 });
  });
  const frame = await (await iframe.elementHandle())!.contentFrame();
  if (!frame) throw new Error("embedded editor frame missing");
  await expect(frame.locator("#ce-save-status")).toContainText("✓ 저장 완료", { timeout: 15000 });
  expect(await windowCount(app)).toBe(windowsBeforeOpening);
  return frame;
}

export async function setEditorViewport(main: Page, projectId: string, width: number, height: number) {
  const iframe = editorIframe(main, projectId);
  const waitForFrameLayout = () =>
    expect.poll(async () => Math.round((await iframe.boundingBox())!.width)).toBeGreaterThan(0);
  let size = main.viewportSize() ?? { width: 1600, height: 1000 };
  for (let i = 0; i < 2; i++) {
    const box = (await iframe.boundingBox())!;
    size = {
      width: Math.round(size.width + width - box.width),
      height: Math.round(size.height + height - box.height),
    };
    await main.setViewportSize(size);
    await waitForFrameLayout();
  }
}

export async function closeEditorTab(main: Page, title: string) {
  await main.getByRole("button", { name: `${title} 탭 닫기`, exact: true }).click();
  await expect(main.getByRole("tab", { name: title, exact: true })).toHaveCount(0);
}
