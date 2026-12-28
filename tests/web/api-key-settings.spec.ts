import { expect, test, type Page } from "@playwright/test";

const openaiKey = "sk-proj-" + "a".repeat(36) + "x9Y8";
const claudeKey = "sk-ant-api03-" + "b".repeat(36) + "z7W6";
const open = async (page: Page, keys = "none", more = "", mode = "desktop") => {
  await page.goto(`/tests/web/fixtures/app-shell.html?mode=${mode}&keys=${keys}${more}`);
  await expect(page.locator(".project-grid")).toBeVisible();
};
const toolbarSettings = (page: Page) => page.getByRole("button", { name: "설정", exact: true }).first();
const openSettings = async (page: Page, keys = "none", more = "") => {
  await open(page, keys, more);
  await toolbarSettings(page).click();
};
const row = (page: Page, provider: "OpenAI" | "Claude") => page.getByRole("group", { name: provider, exact: true });
const field = (page: Page, provider: "OpenAI" | "Claude" = "OpenAI") => page.getByLabel(`${provider} API 키`, { exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const keyCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { appShell: { calls: string[] } }).appShell.calls.filter((call) => call.startsWith("apiCredits.")));
/** The browser's own paste event with this text; the clipboard of the person running the test is not touched. */
const paste = (page: Page, text: string, provider: "OpenAI" | "Claude" = "OpenAI", select = true) =>
  field(page, provider).evaluate((input: HTMLInputElement, { value, select }) => {
    input.focus();
    if (select) input.select();
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", value);
    const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
    // An untrusted event has no default action, so do what the browser would when the app leaves it alone.
    if (input.dispatchEvent(event)) document.execCommand("insertText", false, value);
  }, { value: text, select });

test("a pasted key is saved with Enter, never shown again, and the sidebar changes at once", async ({ page }) => {
  await openSettings(page);
  await expect(row(page, "OpenAI")).toContainText("키 없음");
  await expect(field(page)).toHaveAttribute("type", "password");
  await expect(field(page)).toHaveAttribute("autocomplete", "off");
  await expect(button(page, "OpenAI 잔액 입력, API 키 없음")).toBeVisible();
  await paste(page, `  export OPENAI_API_KEY="${openaiKey}"\n`);
  await expect(field(page)).toHaveValue(openaiKey);
  await field(page).press("Enter");
  await expect(row(page, "OpenAI")).toContainText("연결됨 · 끝 4자리 x9Y8 · 설정에 저장");
  await expect(row(page, "OpenAI").getByRole("status")).toHaveText(/OpenAI 키를 저장했어요. 형식만 확인했고/);
  await expect(button(page, "OpenAI 키 교체")).toBeFocused();
  await expect(button(page, "OpenAI 잔액 입력")).toBeVisible();
  expect(await keyCalls(page)).toEqual([`apiCredits.saveKey openai ${openaiKey}`]);
  expect(await page.content()).not.toContain(openaiKey);
  await expect(row(page, "Claude")).toContainText("키 없음");
});

for (const [name, before, provider, key] of [
  ["a cut key", "sk-proj-abcd", "OpenAI", openaiKey],
  ["the same key", openaiKey, "OpenAI", openaiKey],
  ["the other provider's key", claudeKey, "OpenAI", openaiKey],
  ["the same Claude key", claudeKey, "Claude", claudeKey],
] as const)
  test(`pasting over ${name} without selecting it saves only the new key`, async ({ page }) => {
    await openSettings(page);
    await paste(page, before, provider);
    await field(page, provider).press("End");
    await paste(page, key, provider, false);
    await expect(row(page, provider).getByRole("alert")).toHaveCount(0);
    await expect(field(page, provider)).toHaveValue(key);
    await field(page, provider).press("Enter");
    await expect(row(page, provider)).toContainText(`끝 4자리 ${key.slice(-4)}`);
    expect(await keyCalls(page)).toEqual([`apiCredits.saveKey ${provider.toLowerCase()} ${key}`]);
  });

test("the field shows what is being typed only on request, and forgets it on leaving the settings", async ({ page }) => {
  await openSettings(page);
  await paste(page, openaiKey);
  const show = button(page, "OpenAI API 키 보기");
  await expect(show).toHaveAttribute("aria-pressed", "false");
  await show.click();
  await expect(show).toHaveAttribute("aria-pressed", "true");
  await expect(field(page)).toHaveAttribute("type", "text");
  await button(page, "대시보드").click();
  await toolbarSettings(page).click();
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toHaveAttribute("type", "password");
});

test("each wrong paste says what is wrong and saves nothing", async ({ page }) => {
  await openSettings(page);
  const alert = row(page, "OpenAI").getByRole("alert");
  for (const [text, message] of [
    [claudeKey, "Claude 키예요. 아래 Claude 칸에 붙여넣어 주세요."],
    [openaiKey + "\n" + openaiKey, "키 가운데에 공백이나 줄바꿈이 있어요."],
    ["sk-proj-abc...x9Y8", "키가 잘렸거나 일부가 가려져 있어요."],
    ["sk-" + "a".repeat(40), "sk-proj-로 시작하는 프로젝트 키가 필요해요."],
  ]) {
    await paste(page, text!);
    await expect(alert).toContainText(message!);
    await expect(field(page)).toHaveAttribute("aria-invalid", "true");
    expect(await field(page).evaluate((el) => document.getElementById(el.getAttribute("aria-describedby")!)?.textContent)).toContain(message);
    await button(page, "OpenAI 키 저장").click();
    await expect(alert).toContainText(message!);
    await expect(field(page)).toBeFocused();
    await expect(field(page)).not.toHaveValue("");
  }
  await paste(page, "sk-ant-oat01-" + "c".repeat(40), "Claude");
  await expect(row(page, "Claude").getByRole("alert")).toContainText("관리자 키나 로그인 토큰은 쓸 수 없어요.");
  expect(await keyCalls(page)).toEqual([]);
});

test("typing is not interrupted by an error; leaving the field or saving it empty is", async ({ page }) => {
  await openSettings(page);
  const alert = row(page, "OpenAI").getByRole("alert");
  await field(page).pressSequentially("sk-proj-abc");
  await expect(alert).toHaveCount(0);
  const save = button(page, "OpenAI 키 저장");
  const before = await save.boundingBox();
  await field(page).blur();
  await expect(alert).toContainText("키가 잘렸거나");
  expect(await save.boundingBox()).toEqual(before);
  await field(page).pressSequentially("d");
  await expect(alert).toHaveCount(0);
  await field(page).fill("");
  await field(page).blur();
  await expect(alert).toHaveCount(0);
  await save.click();
  await expect(alert).toHaveText("API 키를 붙여넣어 주세요.");
});

test("replacing keeps the old key until a new one is saved, and cancel goes back", async ({ page }) => {
  await openSettings(page, "saved");
  await expect(field(page)).toHaveCount(0);
  await button(page, "OpenAI 키 교체").click();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("");
  await expect(row(page, "OpenAI")).toContainText("끝 4자리 a1B2");
  await paste(page, claudeKey);
  await button(page, "OpenAI 키 입력 취소").click();
  await expect(button(page, "OpenAI 키 교체")).toBeFocused();
  await expect(row(page, "OpenAI").getByRole("alert")).toHaveCount(0);
  await expect(row(page, "OpenAI")).toContainText("끝 4자리 a1B2");
  await button(page, "OpenAI 키 교체").click();
  await expect(field(page)).toHaveValue("");
  await paste(page, openaiKey);
  await button(page, "OpenAI 키 저장").click();
  await expect(row(page, "OpenAI")).toContainText("끝 4자리 x9Y8");
});

test("a failed save or delete keeps the text and says the old key still works", async ({ page }) => {
  await openSettings(page, "saved", "&save=fail");
  await button(page, "OpenAI 키 교체").click();
  await paste(page, openaiKey);
  await field(page).press("Enter");
  const alert = row(page, "OpenAI").getByRole("alert");
  await expect(alert).toHaveText("키를 저장하지 못했어요. 기존 키를 계속 써요. 다시 시도해주세요.");
  await expect(field(page)).toHaveValue(openaiKey);
  await expect(field(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(alert).toBeVisible();
  await button(page, "OpenAI 키 삭제").click();
  await page.getByRole("dialog").getByRole("button", { name: "삭제" }).click();
  await expect(alert).toHaveText("키를 삭제하지 못했어요. 저장된 키를 계속 써요. 다시 시도해주세요.");
  await expect(button(page, "OpenAI 키 삭제")).toBeFocused();
});

test("deleting says what stops, starts on cancel and ends in the field", async ({ page }) => {
  await openSettings(page, "saved");
  await button(page, "OpenAI 키 삭제").click();
  const dialog = page.getByRole("dialog", { name: "OpenAI API 키를 삭제할까요?" });
  await expect(dialog).toContainText("전사·회의록, 회차 API 전사");
  await expect(dialog).toContainText("OpenAI를 쓸 수 없게 돼요. 이 Mac에 저장한 키만 지워요.");
  await expect(dialog.getByRole("button", { name: "취소" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(button(page, "OpenAI 키 삭제")).toBeFocused();
  expect(await keyCalls(page)).toEqual([]);
  await button(page, "OpenAI 키 삭제").click();
  await dialog.getByRole("button", { name: "삭제" }).click();
  await expect(row(page, "OpenAI")).toContainText("키 없음");
  await expect(row(page, "OpenAI").getByRole("status")).toHaveText("OpenAI 키를 삭제했어요.");
  await expect(field(page)).toBeFocused();
  await expect(button(page, "OpenAI 잔액 입력, API 키 없음")).toBeVisible();
});

test("deleting a key that covers an environment variable names the key used next", async ({ page }) => {
  await openSettings(page, "saved-over-env");
  await button(page, "OpenAI 키 삭제").click();
  await expect(page.getByRole("dialog")).toContainText("삭제하면 환경변수의 키(끝 4자리 e5F6)를 써요.");
  await page.getByRole("dialog").getByRole("button", { name: "삭제" }).click();
  await expect(row(page, "OpenAI")).toContainText("연결됨 · 끝 4자리 e5F6 · 환경변수");
  await expect(button(page, "OpenAI 이 앱에 키 저장")).toBeFocused();
  await expect(button(page, "OpenAI 키 삭제")).toHaveCount(0);
  await button(page, "OpenAI 이 앱에 키 저장").click();
  await expect(row(page, "OpenAI").getByRole("status")).toHaveText("저장하면 환경변수의 키 대신 이 키를 써요.");
});

for (const [state, text, more] of [
  ["env-format", "환경변수에 있는 값이 OpenAI API 키 형식이 아니에요.", { field: true, remove: false }],
  ["env-proxy", "OPENAI_BASE_URL 설정을 확인해 주세요.", { field: true, remove: false }],
  ["file-unsafe", "키 파일의 권한이나 형식이 안전하지 않아", { field: true, remove: false }],
  ["unreadable", "저장된 키 파일을 읽을 수 없어요. OpenAI와 Claude 키를 다시 저장해 주세요.", { field: true, remove: true }],
  ["pinned", "앱을 켤 때 지정한 키 파일을 쓰고 있어요. 여기에 저장한 키는 쓰지 않아요.", { field: false, remove: true }],
  ["pinned-missing", "앱을 켤 때 지정한 키 파일을 찾을 수 없어요.", { field: false, remove: false }],
] as const)
  test(`${state}: the reason is shown with only what can be done here`, async ({ page }) => {
    await openSettings(page, state);
    await expect(row(page, "OpenAI")).toContainText(text);
    await expect(row(page, "OpenAI")).not.toContainText("키 없음");
    await expect(field(page)).toHaveCount(more.field ? 1 : 0);
    await expect(button(page, "OpenAI 키 삭제")).toHaveCount(more.remove ? 1 : 0);
  });

test("the sidebar leads to that provider's field every time, and the toolbar does not take the focus", async ({ page }) => {
  await open(page);
  for (let visit = 0; visit < 2; visit++) {
    await button(page, "Claude 잔액 입력, API 키 없음").click();
    const dialog = page.getByRole("dialog", { name: "Claude API 크레딧" });
    await expect(dialog).toContainText("쓸 수 있는 Claude API 키가 없어 유료 기능을 쓸 수 없어요.");
    await expect(dialog.getByRole("button", { name: "설정에서 API 키 연결" })).toBeFocused();
    await expect(dialog.locator("button.primary")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(field(page, "Claude")).toBeFocused();
    await expect(field(page, "Claude")).toBeInViewport();
    if (visit === 0) await button(page, "대시보드").click();
  }
  await button(page, "대시보드").click();
  await toolbarSettings(page).click();
  await expect(field(page, "Claude")).toBeVisible();
  await expect(field(page, "Claude")).not.toBeFocused();
  await expect(field(page)).not.toBeFocused();
});

test("with a key the balance window is as before, and transcription asks for a key only when there is none", async ({ page }) => {
  await open(page, "saved");
  await button(page, "OpenAI 잔액 입력").click();
  const dialog = page.getByRole("dialog", { name: "OpenAI API 크레딧" });
  await expect(dialog.getByRole("button", { name: "설정에서 API 키 연결" })).toHaveCount(0);
  await expect(dialog.locator("button.primary")).toHaveText("저장");
  await dialog.getByRole("button", { name: "취소" }).click();
  await page.getByText("전사·회의록", { exact: true }).click();
  await expect(button(page, "음성 선택·전사")).toBeVisible();
  await expect(button(page, "설정에서 연결")).toHaveCount(0);

  await open(page);
  await page.getByText("전사·회의록", { exact: true }).click();
  await expect(page.getByText("음성을 전사하려면 OpenAI API 키가 필요해요.")).toBeVisible();
  await button(page, "설정에서 연결").click();
  await expect(field(page)).toBeFocused();
});

test("the keyboard alone saves, and the console link opens outside the app", async ({ page }) => {
  await openSettings(page);
  await expect(row(page, "Claude").getByRole("link", { name: /Claude 콘솔에서 키 만들기/ })).toHaveAttribute("target", "_blank");
  await row(page, "OpenAI").getByRole("link", { name: /OpenAI 콘솔에서 키 만들기/ }).focus();
  await page.keyboard.press("Tab");
  await expect(field(page)).toBeFocused();
  await page.keyboard.insertText(openaiKey);
  await page.keyboard.press("Tab");
  await expect(button(page, "OpenAI API 키 보기")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(row(page, "OpenAI")).toContainText("끝 4자리 x9Y8");
});

for (const mode of ["demo", "web"])
  test(`the ${mode} settings have no key section`, async ({ page }) => {
    await open(page, "none", "", mode);
    await toolbarSettings(page).click();
    await expect(page.locator(".settings-section").first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "API 키", exact: true })).toHaveCount(0);
    await expect(page.locator('input[placeholder^="sk-"]')).toHaveCount(0);
  });
