import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanProfile, closeApp, launchApp, makeProfile, mcpUrl } from "./helpers";
import { LocalStore } from "../../src/backend/storage/local-store";
import { markupFixture } from "../fixtures/markup-editor";
import { writeBlogCards } from "../fixtures/blog-cards";
import { editorIframe } from "./blog-editor-helpers";
import { migrateStore } from "../../src/backend/migration/store-migrate";

test("Blog projects show the actual draft photo and save freely written notes without a canonical article", async () => {
  const profile = await makeProfile();
  let app;
  let client: Client | undefined;
  try {
    for (const directory of ["drafts", "previews"]) await mkdir(path.join(profile, directory));
    const draft = `## Actual draft\n\n![[vault/${path.basename(profile)}/previews/lunch.png]]\n`;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/3VQAAAAASUVORK5CYII=", "base64");
    await writeFile(path.join(profile, "previews/lunch.png"), png);
    await writeFile(path.join(profile, "drafts/long.markup.md"), draft);
    await writeFile(path.join(profile, "media-scenes.json"), JSON.stringify({ version: 1, scenes: [
      { id: "lunch", source: "IMG_1000.JPG", preview: "previews/lunch.png", observed: "Lunch photo" },
    ] }));
    await writeFile(path.join(profile, "workflow.yaml"), `version: 1
id: markdown-recall-fixture
title: Markdown recall
entry: recall
steps:
  - id: recall
    title: 기억 메모
    kind: task
    instruction: 사진과 초안을 보며 메모한다.
    inputs: [drafts/long.markup.md]
    outputs: [context/recall-submitted.md]
    completion: [작성자가 완료를 확인]
    on: {done: $complete}
`);
    // A run needs an existing card. The card has no manuscript: recall comes before the article.
    await new LocalStore(profile).update((d) => ({ ...d, projects: [{ id: "draft-without-canonical-article",
      title: "Synthetic recall", date: "2026-11-01", stage: "idea", nextAction: "Read", publicURL: "", shared: false }] }));
    const canonicalRoot = path.join(profile, "canonical");
    await mkdir(canonicalRoot);
    await writeBlogCards(profile, [{ id: "canonical", title: "Canonical recall", config: await markupFixture(canonicalRoot) }]);
    // A second recall card lets us verify that row clicks cannot replace an unsaved memo.
    await new LocalStore(profile).update((d) => ({ ...d, projects: [...d.projects,
      { id: "second-recall", title: "Second recall", date: "2026-11-01", stage: "idea", nextAction: "", publicURL: "", shared: false },
      { id: "no-recall", title: "No recall", date: "2026-11-01", stage: "idea", nextAction: "", publicURL: "", shared: false,
        publications: [{ channel: "blog", status: "planned", url: "" }] },
    ] }));
    await migrateStore({ mode: "apply", profile, workflowRoot: path.join(profile, "workflow-data") });
    app = await launchApp(profile, false, { REELS_PHOTOS_DEMO_QA: "1" });
    const page = await app.firstWindow();
    const run = await page.evaluate((input) => window.reels!.workflow!.request("create", input), {
      workspace: profile, definitionFile: "workflow.yaml", instructions: "Synthetic only",
      projectId: "draft-without-canonical-article",
      title: "Synthetic recall", trackedFiles: ["media-scenes.json", "drafts/long.markup.md"],
    });
    for (const projectId of ["second-recall", "canonical"]) {
      const workspace = path.join(profile, projectId + "-workflow");
      await mkdir(path.join(workspace, "drafts"), { recursive: true });
      await writeFile(path.join(workspace, "drafts/long.markup.md"), "## Other draft\n");
      await writeFile(path.join(workspace, "workflow.yaml"), await readFile(path.join(profile, "workflow.yaml")));
      await page.evaluate((input) => window.reels!.workflow!.request("create", input), {
        workspace, definitionFile: "workflow.yaml", instructions: "Synthetic only", projectId,
        title: projectId === "canonical" ? "Canonical recall" : "Second recall", trackedFiles: ["drafts/long.markup.md"],
      });
    }
    // The card's progress and the workbench name the same run.
    const progress = await page.evaluate(() => window.reels!.projects!.progress!());
    expect(progress?.progress.find((p) => p.projectId === "draft-without-canonical-article")?.runId).toBe(run.runId);
    await page.getByRole("button", { name: "블로그", exact: true }).click();
    const waiting = page.getByRole("region", { name: "기억 메모 대기" });
    await expect(waiting.getByRole("article", { name: "Synthetic recall" })).toBeVisible();
    const list = page.getByRole("region", { name: "블로그 프로젝트 목록" });
    const row = list.getByRole("article", { name: "Synthetic recall", exact: true });
    const otherRow = list.getByRole("article", { name: "Second recall", exact: true });
    const noRecallRow = list.getByRole("article", { name: "No recall", exact: true });
    await expect(noRecallRow.getByRole("button", { name: "원고 없음" })).toBeDisabled();
    await noRecallRow.getByText("No recall", { exact: true }).click();
    await expect(page.getByRole("region", { name: "블로그 기억 작업판" })).toHaveCount(0);
    // Even with a recall run, a connected manuscript keeps its editor entry point.
    const canonicalRow = list.getByRole("article", { name: "Canonical recall", exact: true });
    await expect(waiting.getByRole("article", { name: "Canonical recall" })).toBeVisible();
    await canonicalRow.getByRole("button", { name: "프로젝트 열기" }).click();
    await expect(editorIframe(page, "canonical")).toBeVisible();
    await page.getByRole("tab", { name: "프로젝트", exact: true }).click();
    await expect(row.getByRole("button", { name: "기억 메모 열기" })).toBeEnabled();
    await row.getByRole("button", { name: "기억 메모 열기" }).click();
    const board = page.getByRole("region", { name: "블로그 기억 작업판" });
    await expect(board.getByRole("heading", { name: "Actual draft" })).toBeVisible();
    const photo = board.getByRole("img", { name: "lunch.png" });
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);

    await expect(list).toBeVisible();
    await expect(waiting).toHaveCount(0);
    await page.getByRole("button", { name: "메모 목록", exact: true }).click();
    await row.getByText("Synthetic recall", { exact: true }).click();
    await expect(board.getByRole("heading", { name: "Actual draft" })).toBeVisible();

    const note = "기억 메모\n\n- 줄바꿈 유지 🌹\n";
    await board.getByRole("textbox", { name: "기억 메모" }).fill(note);
    await expect(page.getByRole("button", { name: "메모 목록", exact: true })).toBeDisabled();
    await expect(otherRow.getByRole("button", { name: "기억 메모 열기" })).toBeDisabled();
    await otherRow.getByText("Second recall", { exact: true }).click();
    await expect(board.getByRole("heading", { name: "Actual draft" })).toBeVisible();
    await expect(board.getByRole("textbox", { name: "기억 메모" })).toHaveValue(note);
    await board.getByRole("button", { name: "메모 저장" }).click();
    await expect(board.getByText("저장된 메모", { exact: true })).toBeVisible();
    expect(await readFile(path.join(profile, "context/recall.md"), "utf8")).toBe(note);
    await expect(otherRow.getByRole("button", { name: "기억 메모 열기" })).toBeEnabled();
    await otherRow.getByText("Second recall", { exact: true }).click();
    await expect(board.getByRole("heading", { name: "Other draft" })).toBeVisible();
    await page.getByRole("button", { name: "메모 목록", exact: true }).click();
    await waiting.getByRole("article", { name: "Synthetic recall", exact: true }).getByRole("button", { name: "기억 메모 열기" }).click();
    await expect(board.getByRole("textbox", { name: "기억 메모" })).toHaveValue(note);
    await expect(readFile(path.join(profile, "context/recall-submitted.md"))).rejects.toMatchObject({ code: "ENOENT" });
    const current = await page.evaluate((runId) => window.reels!.workflow!.request("get", { runId }), run.runId);
    expect(current.task.taskId).toBe(run.task.taskId);
    expect(current.stepId).toBe("recall");
    // The card's 「기억 메모 열기」 opens the same run's workbench in the blog tab.
    await page.getByRole("button", { name: "메모 목록", exact: true }).click();
    await expect(board).toHaveCount(0);
    await page.getByRole("button", { name: "대시보드", exact: true }).click();
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Synthetic recall", exact: true }) });
    await card.getByRole("button", { name: "기억 메모 열기" }).click();
    await expect(board.getByRole("heading", { name: "Actual draft" })).toBeVisible();
    await expect(board.getByRole("textbox", { name: "기억 메모" })).toHaveValue(note);

    client = new Client({ name: "blog-recall-qa", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("/workflow/mcp", mcpUrl(profile))));
    const args = { runId: run.runId, taskId: run.task.taskId };
    const read = await client.callTool({ name: "reels_workflow_recall-read", arguments: args });
    expect(read.isError, JSON.stringify(read.content)).not.toBe(true);
    const { revision, noteLength } = read.structuredContent as { revision: string; noteLength: number };
    const append = (value: Record<string, unknown>) =>
      client!.callTool({ name: "reels_workflow_recall-append", arguments: { ...args, revision, noteLength, ...value } });
    const speech = "맛은 달았고, 사진 순서는 바꿔줘.";
    const appended = note + "\n" + speech;
    expect((await append({ text: speech, submit: true })).isError).toBe(true);
    expect((await append({ text: speech, taskId: "old-task" })).isError).toBe(true);
    const first = await Promise.all([append({ text: speech }), append({ text: speech })]);
    expect(first.every((result) => result.isError !== true)).toBe(true);
    expect(first.filter((result) => (result.structuredContent as { alreadySaved?: boolean } | undefined)?.alreadySaved === true)).toHaveLength(1);
    expect((await append({ text: "서로 다른 동시 메모" })).isError).toBe(true);
    expect(await readFile(path.join(profile, "context/recall.md"), "utf8")).toBe(appended);
    await board.getByRole("button", { name: "저장된 메모 새로고침" }).click();
    await expect(board.getByRole("textbox", { name: "기억 메모" })).toHaveValue(appended);
    await expect(readFile(path.join(profile, "context/recall-submitted.md"))).rejects.toMatchObject({ code: "ENOENT" });
    const afterAppend = await page.evaluate((runId) => window.reels!.workflow!.request("get", { runId }), run.runId);
    expect(afterAppend.task?.taskId).toBe(run.task.taskId);

    await writeFile(path.join(profile, "context/recall.md"), "parallel edit");
    await board.getByRole("textbox", { name: "기억 메모" }).fill("new note");
    await expect(board.getByRole("button", { name: "저장된 메모 새로고침" })).toBeDisabled();
    await board.getByRole("button", { name: "메모 저장" }).click();
    await expect(board.getByRole("alert")).toContainText("메모가 다른 곳에서 바뀌었어요");
    expect(await readFile(path.join(profile, "context/recall.md"), "utf8")).toBe("parallel edit");
    expect(await readFile(path.join(profile, "drafts/long.markup.md"), "utf8")).toBe(draft);
    await board.getByRole("textbox", { name: "기억 메모" }).fill(appended);
    await expect(board.getByRole("button", { name: "메모 저장" })).toBeDisabled();
  } finally {
    await client?.close();
    await closeApp(app);
    await cleanProfile(profile);
  }
});
