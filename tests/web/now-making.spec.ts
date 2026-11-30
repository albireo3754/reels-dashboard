import { expect, test } from "@playwright/test";

const edit = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const card = (id: string, title: string, stage: string, nextAction: string, edits: string[], extra = {}) => ({
  id, title, stage, nextAction, date: "2026-11-29", publicURL: "", shared: false,
  production: { schemaVersion: 1, edits: edits.map((e) => ({ kind: "video", id: e })), mergedIds: [], exports: [] },
  ...extra,
});

test("the reels being edited right now sit above the board with their next step", async ({ page }) => {
  const projects = [
    card("content:matsuri", "축제 아이스크림 가게", "review", "두 버전의 첫 3초를 보고 게시 후보 고르기", [edit(1)]),
    card("content:sukseongdo", "숙성 고기 식당", "editing", "24초 대본 검토본 확인", [edit(2)]),
    card("content:old", "지난달 산책", "editing", "오래된 작업", [edit(3)]),
    card("capture:2026-11-29", "촬영 · 2026-11-29", "captured", "촬영본 검토", [edit(4)]),
  ];
  const editor = [
    [edit(1), ago(1)], [edit(2), ago(6)], [edit(3), ago(24 * 10)], [edit(4), ago(1)],
  ].map(([id, updatedAt]) => ({ schemaVersion: 1, id, updatedAt, source: { name: `${id}.mov` }, settings: {} }));
  await page.addInitScript(({ projects, editor }) => {
    if (localStorage.getItem("reels-dashboard-demo-v1")) return;
    localStorage.setItem("reels-dashboard-demo-v1", JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(), projects }));
    localStorage.setItem("reels-editor-demo-v1", JSON.stringify(editor));
  }, { projects, editor });
  await page.goto("/?demo=1");

  const section = page.getByTestId("now-making");
  await expect(section.getByRole("heading", { name: /지금 제작 중/ })).toBeVisible();
  const cards = section.getByRole("listitem");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText("축제 아이스크림 가게");
  await expect(cards.nth(0)).toContainText("릴스");
  await expect(cards.nth(0)).toContainText("내 확인 필요");
  await expect(cards.nth(0)).toContainText("두 버전의 첫 3초를 보고 게시 후보 고르기");
  await expect(cards.nth(0)).toContainText("1시간 전 작업");
  await expect(cards.nth(1)).toContainText("숙성 고기 식당");
  await expect(cards.nth(1)).toContainText("편집 중");

  const board = page.getByRole("region", { name: /진행 중인 작업|콘텐츠 보드/ });
  const sectionBox = await section.boundingBox();
  const boardBox = await board.boundingBox();
  expect(sectionBox!.y).toBeLessThan(boardBox!.y);
});
