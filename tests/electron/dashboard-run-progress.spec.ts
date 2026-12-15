import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { UnifiedStore, storeFileOf } from "../../src/shared/lib/store/unified-store";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";

test("a finished run is visible on both dashboard cards even when the manual stage is idea", async () => {
  const profile = await makeProfile();
  let app: ElectronApplication | undefined;
  try {
    const note = join(profile, "review.md");
    await writeFile(note, "검토 자료");
    const store = UnifiedStore.open(storeFileOf(profile), { create: true });
    try {
      store.transaction(() => store.writeDashboard({
        schemaVersion: 1, updatedAt: new Date().toISOString(), projects: [{
          id: "synthetic-post", title: "테스트 식당", date: "2026-11-29",
          resources: [{ role: "document", label: "검토 자료", path: note }],
          publications: [{ channel: "blog", status: "planned", url: "" }],
          stage: "idea", nextAction: "미리보기 확인", publicURL: "", shared: false,
        }],
      }));
      store.recordRun({
        runId: "synthetic-review", title: "테스트 원고", workspace: profile,
        definition: "/synthetic/workflows/blog-v3.yaml", definitionId: "blog-v3", definitionTitle: "블로그 v3", stage: "visual_review",
        stepId: "visual_review", stepTitle: "최종 화면 검토", status: "ready",
        waitingOn: null, blockedReason: null,
      }, { projectId: "synthetic-post", channel: "blog" });
    } finally {
      store.close();
    }
    app = await launchApp(profile, false);
    const page = await app.firstWindow();
    await page.getByRole("button", { name: "대시보드", exact: true }).click();
    const now = page.getByTestId("now-making").getByRole("listitem", { name: "제작 중: 테스트 식당" });
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "테스트 식당" }) });
    await card.getByRole("button", { name: "테스트 식당 미디어 보기" }).click();
    const detail = page.getByRole("dialog", { name: "테스트 식당 자료와 진행사항" });
    await expect(detail).toContainText("블로그 v3 · 최종 화면 검토 · 검토 완료");
    await expect(detail.getByLabel("카드 단계: 아이디어")).toBeVisible();
    await detail.getByRole("button", { name: "미디어 닫기" }).click();
    for (const item of [now, card]) {
      await expect(item).toContainText("블로그 v3 · 최종 화면 검토 · 검토 완료");
      await expect(item.getByLabel("카드 단계: 아이디어")).toBeVisible();
    }
    // Only a run waiting for the recall note has a button (it opens the blog tab's workbench).
    await expect(card.getByRole("button", { name: "기억 메모 열기" })).toHaveCount(0);
  } finally {
    await closeApp(app);
    await cleanProfile(profile);
  }
});
