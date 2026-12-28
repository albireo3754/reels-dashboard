import { expect, type Frame, type Page } from "@playwright/test";

type StandaloneEditorPage = Page;
type EmbeddedEditorFrame = Frame;
type EditorScope = StandaloneEditorPage | EmbeddedEditorFrame;

export async function openEditorMenu(scope: EditorScope) {
  await scope.getByRole("button", { name: "더 보기", exact: true }).click();
  const menu = scope.getByRole("menu", { name: "편집 메뉴" });
  await expect(menu).toBeVisible();
  return menu;
}

export async function chooseEditorMenu(
  scope: EditorScope,
  name: string | RegExp,
  role: "menuitem" | "menuitemcheckbox" = "menuitem",
) {
  const menu = await openEditorMenu(scope);
  await menu.getByRole(role, { name, exact: typeof name === "string" }).click();
  await expect(menu).toHaveCount(0);
}

export async function closeEditorMenu(scope: EditorScope) {
  const menu = scope.getByRole("menu", { name: "편집 메뉴" });
  const menuTrigger = scope.getByRole("button", { name: "더 보기", exact: true });
  await menuTrigger.press("Escape");
  await expect(menu).toHaveCount(0);
}
