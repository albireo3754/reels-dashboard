import { expect, test } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";

test("desktop shows private credit rings and blocks unchecked submissions", async () => {
  const profile = await makeProfile();
  const observedAt = new Date(Date.now() - 10_000).toISOString();
  await writeFile(path.join(profile, "meeting-credit-observations.json"), JSON.stringify({
    openai: { observedAt, expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      totalUsd: 100, remainingUsd: 22, exclusiveSpend: false, inferredGrant: true },
  }), { mode: 0o600 });
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    app = await launchApp(profile, false, {
      OPENAI_API_KEY: undefined, ANTHROPIC_API_KEY: undefined,
      REELS_MEETING_CREDENTIALS_FILE: path.join(profile, "does-not-exist.env"),
    });
    const page = await app.firstWindow();
    await expect(page.locator(".sidebar").getByText("OpenAI", { exact: true })).toBeVisible();
    await expect(page.locator("main .api-credit")).toHaveCount(0);
    await page.getByRole("button", { name: "쇼츠", exact: true }).click();
    await expect(page.locator(".sidebar").getByText("Claude", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "대시보드", exact: true }).click();
    await expect(page.getByText(/확인한 잔액.*22.*구독분 추정/)).toBeVisible();
    await expect(page.getByText(/잔액 확인 안 됨/)).toBeVisible();
    await page.getByRole("button", { name: "OpenAI 잔액 입력" }).click();
    const balance = page.getByRole("dialog", { name: "OpenAI API 크레딧" });
    await expect(balance.locator("time")).toHaveAttribute("datetime", observedAt);
    await expect(balance).toContainText(/콘솔 잔액.*22.*구독 지급분을 추정/);
    await balance.getByRole("button", { name: "취소" }).click();
    await page.getByText("전사·회의록", { exact: true }).click();
    await expect(page.getByRole("button", { name: "음성 선택·전사" })).toBeDisabled();
    await page.getByRole("textbox", { name: "전사 원문" }).fill("합성 테스트 원문");
    await page.getByRole("checkbox", { name: /기존 Codex/ }).check();
    await expect(page.getByRole("button", { name: "회의록 만들기" })).toBeDisabled();
    await page.getByRole("checkbox", { name: /AI 제공자에게 보내는/ }).check();
    await expect(page.getByRole("button", { name: "회의록 만들기" })).toBeEnabled();

    await expect(page.getByText(/잔액 확인 안 됨 · API 키 없음/)).toBeVisible();
    const sidebarCreditRing = page.getByRole("button", { name: "Claude 잔액 입력" });
    await sidebarCreditRing.click();
    const dialog = page.getByRole("dialog", { name: "Claude API 크레딧" });
    await expect(dialog.getByRole("table")).toContainText("전사·회의록");
    await expect(dialog.getByRole("table")).toContainText("✦ 추천 받기");
    await dialog.getByRole("textbox", { name: "총 크레딧(USD)" }).fill("50");
    await dialog.getByRole("textbox", { name: "남은 잔액(USD)" }).fill("80");
    await dialog.getByLabel("만료 시각").fill("2099-01-01T09:00");
    await dialog.getByRole("button", { name: "저장" }).click();
    await expect(dialog.getByRole("alert")).toContainText("남은 잔액");
    await dialog.getByRole("textbox", { name: "남은 잔액(USD)" }).fill("40");
    await dialog.getByRole("button", { name: "저장" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".sidebar").getByText(/확인한 잔액.*40.*50/)).toBeVisible();
    const saved = JSON.parse(await readFile(path.join(profile, "meeting-credit-observations.json"), "utf8"));
    expect(saved.claude).toMatchObject({ totalUsd: 50, remainingUsd: 40, exclusiveSpend: false });
    expect(saved.openai.remainingUsd).toBe(22);

    await page.getByRole("button", { name: "설정", exact: true }).click();
    const key = page.getByRole("group", { name: "OpenAI", exact: true });
    await expect(key).toContainText("앱을 켤 때 지정한 키 파일을 찾을 수 없어요.");
    await expect(key.getByRole("textbox")).toHaveCount(0);
    await expect(page.getByLabel("OpenAI API 키", { exact: true })).toHaveCount(0);
  } finally {
    if (app) await closeApp(app);
    await cleanProfile(profile);
  }
});
