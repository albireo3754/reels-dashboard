import { expect, test, type Page } from "@playwright/test";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";

const key = "sk-proj-" + "a".repeat(36) + "x9Y8";
/** The empty name turns the default key file off, so the run neither reads nor needs the one of this Mac's user. */
const noKeyAnywhere = {
  REELS_API_CREDENTIALS_FILE: "", REELS_MEETING_CREDENTIALS_FILE: undefined,
  OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined, OPENAI_BASE_URL: undefined, ANTHROPIC_BASE_URL: undefined,
};
const answers = (page: Page) =>
  page.evaluate(async () => JSON.stringify([await window.reels!.apiCredits!.keys(), await window.reels!.apiCredits!.list()]));
async function openTranscription(page: Page) {
  await page.getByRole("button", { name: "대시보드", exact: true }).click();
  await page.getByText("전사·회의록", { exact: true }).click();
  await page.getByRole("checkbox", { name: /AI 제공자에게 보내는/ }).check();
  return page.getByRole("button", { name: "음성 선택·전사" });
}

test("a key pasted in the settings turns transcription on without a restart, survives one, and can be deleted", async () => {
  const profile = await makeProfile();
  const file = path.join(profile, "api-keys.json");
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    app = await launchApp(profile, false, noKeyAnywhere);
    let page = await app.firstWindow();
    await expect(await openTranscription(page)).toBeDisabled();
    await page.getByRole("button", { name: "OpenAI 잔액 입력, API 키 없음" }).click();
    await page.getByRole("dialog", { name: "OpenAI API 크레딧" }).getByRole("button", { name: "설정에서 API 키 연결" }).click();
    const field = page.getByLabel("OpenAI API 키", { exact: true });
    await expect(field).toBeFocused();
    await page.keyboard.insertText(`OPENAI_API_KEY=${key} `);
    await page.keyboard.press("Enter");
    const section = page.getByRole("group", { name: "OpenAI", exact: true });
    await expect(section).toContainText("연결됨 · 끝 4자리 x9Y8 · 설정에 저장");
    await expect(page.getByRole("button", { name: "OpenAI 키 교체" })).toBeFocused();
    expect(await answers(page)).not.toContain(key.slice(0, -4));
    expect(await page.content()).not.toContain(key);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ openai: key });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await expect(await openTranscription(page)).toBeEnabled();

    await closeApp(app);
    app = await launchApp(profile, false, noKeyAnywhere);
    page = await app.firstWindow();
    await expect(await openTranscription(page)).toBeEnabled();
    await page.getByRole("button", { name: "설정", exact: true }).click();
    await page.getByRole("button", { name: "OpenAI 키 삭제" }).click();
    const confirm = page.getByRole("dialog", { name: "OpenAI API 키를 삭제할까요?" });
    await expect(confirm.getByRole("button", { name: "취소" })).toBeFocused();
    await confirm.getByRole("button", { name: "삭제" }).click();
    await expect(page.getByLabel("OpenAI API 키", { exact: true })).toBeFocused();
    await expect(stat(file)).rejects.toThrow(/ENOENT/);
    await expect(await openTranscription(page)).toBeDisabled();
  } finally {
    if (app) await closeApp(app);
    await cleanProfile(profile);
  }
});
