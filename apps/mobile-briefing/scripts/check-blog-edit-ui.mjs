// Local-only browser check for /blog/edit. Never targets production.
//   npm run dev -- --port 5227   then   npm run test:blog-edits-ui
// Every /api/blog-edits* call is answered here with the documented JSON, so neither the
// database nor the feature switch is needed. The local Sites mock signs the browser in.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, expect } from "@playwright/test";

const origin = process.env.MONITOR_TEST_ORIGIN ?? "http://127.0.0.1:5227";
assert.ok(
  ["127.0.0.1", "localhost"].includes(new URL(origin).hostname),
  "Local fixtures only",
);
const shots = process.env.BLOG_EDITS_ARTIFACT_DIR;
if (shots) await mkdir(shots, { recursive: true });

const R1 = "a".repeat(64);
const R2 = "b".repeat(64);
const contentId = "합성-글";
const now = () => new Date().toISOString();
const paragraphs = () => [
  { id: "P1", bundle: "들어가며", text: "첫 줄이에요 \n둘째 줄이에요  " },
  { id: "P2", bundle: "들어가며", text: "두 번째 문단" },
  { id: "P3", bundle: "기본찬", text: "세 번째 문단" },
  { id: "P4", bundle: "기본찬", text: "표식 **굵게** 문단", locked: true },
  { id: "P5", bundle: "기본찬", text: "", locked: true },
];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

let server;
let serial;
function reset(change = {}) {
  serial = 0;
  server = {
    enabled: true,
    applierOnline: true,
    outline: {
      contentId,
      title: "합성 원고",
      revision: R1,
      updatedAt: now(),
      paragraphs: paragraphs(),
    },
    items: [],
    posts: [],
    cancels: [],
    reads: 0,
    // Set to answer the next proposal by hand: "abort", "lost" (stored, answer dropped) or {status, body}.
    next: null,
    status: 200,
    ...change,
  };
}
const id = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
function item(change) {
  serial += 1;
  const at = new Date(Date.now() - 3600_000 + serial * 1000).toISOString();
  return {
    id: id(serial),
    contentId,
    paragraphId: "P1",
    baseRevision: R1,
    before: "이전 글",
    text: "보낸 글",
    origin: "mobile",
    status: "queued",
    createdAt: at,
    updatedAt: at,
    finishedAt: null,
    resultRevision: null,
    errorCode: null,
    warning: null,
    ...change,
  };
}
const add = (change) => {
  const added = item(change);
  server.items.unshift(added);
  return added;
};
const setText = (paragraphId, text, revision = R2) => {
  server.outline.paragraphs.find((p) => p.id === paragraphId).text = text;
  server.outline.revision = revision;
};
async function answer(route) {
  const request = route.request();
  const url = new URL(request.url());
  const reply = (status, body) =>
    route.fulfill({
      status,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  if (request.method() === "GET") {
    server.reads += 1;
    if (server.status !== 200)
      return reply(server.status, { error: "UNAUTHORIZED" });
    const { enabled, applierOnline, outline, items } = server;
    if (!url.searchParams.has("content"))
      return reply(200, {
        enabled,
        applierOnline,
        items,
        contents: outline
          ? [
              {
                contentId,
                title: outline.title,
                revision: outline.revision,
                updatedAt: outline.updatedAt,
                paragraphCount: outline.paragraphs.length,
              },
            ]
          : [],
      });
    assert.equal(url.searchParams.get("content"), contentId);
    return reply(200, { enabled, applierOnline, outline, items });
  }
  assert.equal(request.method(), "POST");
  assert.equal(request.headers()["content-type"], "application/json");
  const body = request.postDataJSON();
  const cancel = /^\/api\/blog-edits\/([0-9a-f-]{36})\/cancel$/.exec(
    url.pathname,
  );
  if (cancel) {
    assert.deepEqual(body, {});
    server.cancels.push(cancel[1]);
    const target = server.items.find((i) => i.id === cancel[1]);
    if (target.status !== "queued")
      return reply(409, { error: "NOT_CANCELLABLE", status: target.status });
    Object.assign(target, { status: "cancelled", finishedAt: now() });
    return reply(200, { item: target });
  }
  assert.equal(url.pathname, "/api/blog-edits");
  server.posts.push(body);
  const next = server.next;
  server.next = null;
  if (next === "abort") return route.abort();
  if (next && next !== "lost") return reply(next.status, next.body);
  const { idempotencyKey, ...proposal } = body;
  assert.match(idempotencyKey, UUID);
  const added = add({ ...proposal, createdAt: now(), updatedAt: now() });
  if (next === "lost") return route.abort();
  return reply(201, { item: added });
}

const browser = await chromium.launch({ headless: true });
const checks = [];
const errors = [];
try {
  reset();
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 390, height: 844 },
    timezoneId: "Asia/Seoul",
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(origin + "/api/blog-edits**", answer);
  const link = "/blog/edit?content=" + encodeURIComponent(contentId);
  const open = async (change) => {
    reset(change);
    await page.goto(origin + link);
  };
  const block = (p) => page.locator(`[data-paragraph="${p}"]`);
  const refresh = async () => {
    const before = server.reads;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => server.reads).toBeGreaterThan(before);
  };
  const button = (scope, name) =>
    scope.getByRole("button", { name, exact: true });
  const shot = async (name) => {
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      name + ": no sideways scroll",
    );
    if (shots)
      await page.screenshot({
        path: path.join(shots, name + ".png"),
        fullPage: true,
      });
  };

  await open();
  await expect(
    page.getByRole("heading", { name: "합성 원고", level: 1 }),
  ).toBeVisible();
  assert.equal(new URL(page.url()).searchParams.get("content"), contentId);
  await expect(page.getByText("Mac 연결됨")).toBeVisible();
  assert.deepEqual(await page.locator("h2").allTextContents(), [
    "들어가며",
    "기본찬",
  ]);
  assert.equal(
    await block("P1").locator(".edit-text").textContent(),
    paragraphs()[0].text,
  );
  assert.equal(await block("P5").count(), 0);
  await expect(page.getByRole("link", { name: "← 원고 보기" })).toHaveAttribute(
    "href",
    "/blog?content=" + encodeURIComponent(contentId),
  );
  await expect(block("P4").getByText("PC에서만 수정")).toBeVisible();
  assert.equal(await block("P4").getByRole("button").count(), 0);
  await block("P4").locator(".edit-text").click();
  assert.equal(await page.locator("textarea").count(), 0);
  await shot("list");
  checks.push("list, bundles, sign-in return, locked paragraph has no button");

  await block("P1").locator(".edit-text").click();
  const typed = block("P1").getByLabel("문단 수정");
  const send = button(block("P1"), "Mac에 보내기");
  await expect(typed).toHaveValue(paragraphs()[0].text);
  await expect(send).toBeDisabled();
  await typed.fill("  \n ");
  await expect(send).toBeDisabled();
  await typed.fill("가".repeat(1201));
  await expect(send).toBeDisabled();
  await typed.fill("가".repeat(1200));
  await expect(send).toBeEnabled();
  await typed.fill("고친 첫 문단\n\n새 문단");
  await shot("editor");
  await send.click();
  await expect(block("P1").getByText("Mac 반영 대기")).toBeVisible();
  assert.equal(server.posts.length, 1);
  assert.match(server.posts[0].idempotencyKey, UUID);
  assert.deepEqual(server.posts[0], {
    idempotencyKey: server.posts[0].idempotencyKey,
    contentId,
    baseRevision: R1,
    paragraphId: "P1",
    before: paragraphs()[0].text,
    text: "고친 첫 문단\n\n새 문단",
  });
  assert.equal(await page.locator("textarea").count(), 0);
  assert.equal(
    await block("P1").locator(".edit-sent").textContent(),
    "고친 첫 문단\n\n새 문단",
  );
  assert.equal(await button(block("P1"), "수정").count(), 0);
  await shot("queued");
  await button(block("P1"), "취소").click();
  await expect(page.getByText("취소했어요.")).toBeVisible();
  assert.deepEqual(server.cancels, [server.items[0].id]);
  await expect(block("P1").getByText("Mac 반영 대기")).toHaveCount(0);
  await expect(button(block("P1"), "수정")).toBeVisible();
  checks.push("send limits, request body, queued badge, cancel");

  await open();
  await button(block("P2"), "수정").click();
  await block("P2").getByLabel("문단 수정").fill("쓰는 중인 글");
  add({ paragraphId: "P3", text: "채팅이 보낸 글", origin: "chat" });
  await refresh();
  await expect(block("P3").getByText("GPT 채팅에서")).toBeVisible();
  const reads = server.reads;
  Object.assign(server.items[0], {
    status: "applied",
    resultRevision: R2,
    finishedAt: now(),
  });
  setText("P3", "채팅이 보낸 글");
  await expect(block("P3").getByText(/^반영됨 \d\d:\d\d$/)).toBeVisible({
    timeout: 9000,
  });
  assert.ok(server.reads > reads);
  await expect(block("P3").locator(".edit-text")).toHaveText("채팅이 보낸 글");
  await expect(block("P2").getByLabel("문단 수정")).toHaveValue("쓰는 중인 글");
  await button(block("P2"), "닫기").click();
  await button(block("P2"), "쓰던 글 이어서 고치기").click();
  await expect(block("P2").getByLabel("문단 수정")).toHaveValue("쓰는 중인 글");
  await button(block("P2"), "Mac에 보내기").click();
  await expect(block("P2").getByText("Mac 반영 대기")).toBeVisible();
  assert.equal(server.posts[0].baseRevision, R2);
  checks.push("polling shows the applied text and keeps what is being typed");

  const outcome = async (change) => {
    await open();
    add({ finishedAt: now(), ...change });
    await refresh();
  };
  await outcome({
    status: "applied",
    resultRevision: R2,
    warning: "CONCURRENT_EDIT",
  });
  await expect(
    block("P1").getByText(
      "반영됐지만 같은 순간 PC에서도 고쳤어요. PC에서 확인해 주세요",
    ),
  ).toBeVisible();
  for (const [errorCode, text] of [
    ["CONTENT_UNAVAILABLE", "이 글은 지금 Mac에서 고칠 수 없어요"],
    ["TEXT_INVALID", "보낸 글을 원고 형식으로 바꾸지 못했어요"],
    ["VALIDATION_FAILED", "원고 검사에 걸려 저장하지 않았어요"],
    ["APPLY_FAILED", "Mac에서 저장하지 못했어요"],
  ]) {
    await outcome({ status: "rejected", errorCode });
    await expect(block("P1").getByText(text)).toBeVisible();
    await expect(block("P1").locator(".edit-sent")).toHaveText("보낸 글");
  }
  await outcome({ status: "conflict", errorCode: "PARAGRAPH_CHANGED" });
  await expect(
    block("P1").getByText(
      "그 사이 문단이 바뀌었어요. 최신 글을 보고 다시 고쳐 주세요",
    ),
  ).toBeVisible();
  await shot("conflict");
  await button(block("P1"), "보낸 글 다시 넣기").click();
  await expect(typed).toHaveValue("보낸 글");
  await send.click();
  await expect(block("P1").getByText("Mac 반영 대기")).toBeVisible();
  assert.equal(server.posts[0].before, paragraphs()[0].text);
  assert.equal(server.posts[0].text, "보낸 글");
  await outcome({
    status: "conflict",
    errorCode: "PARAGRAPH_MISSING",
    paragraphId: "gone",
  });
  await expect(
    page.getByText("그 사이 문단이 없어져서 반영하지 않았어요"),
  ).toBeVisible();
  checks.push("applied, conflict and rejected wording; sent text goes back in");

  await open();
  await button(block("P1"), "수정").click();
  await typed.fill("내가 쓴 글");
  setText("P1", "PC에서 고친 글");
  server.next = {
    status: 409,
    body: { error: "PARAGRAPH_CHANGED", revision: R2 },
  };
  await send.click();
  await expect(
    block("P1").getByText("고치는 사이 문단이 바뀌었어요"),
  ).toBeVisible();
  await expect(block("P1").locator(".edit-stale .edit-sent")).toHaveText(
    "PC에서 고친 글",
  );
  await expect(typed).toHaveValue("내가 쓴 글");
  await expect(send).toBeDisabled();
  await shot("changed-while-editing");
  await button(block("P1"), "내가 쓴 글로 계속").click();
  await send.click();
  await expect(block("P1").getByText("Mac 반영 대기")).toBeVisible();
  assert.equal(server.posts[1].before, "PC에서 고친 글");
  assert.equal(server.posts[1].baseRevision, R2);
  assert.notEqual(
    server.posts[1].idempotencyKey,
    server.posts[0].idempotencyKey,
  );
  checks.push("a paragraph changed meanwhile is never overwritten unseen");

  await open();
  await button(block("P1"), "수정").click();
  await typed.fill("나중 글");
  const waiting = add({ text: "먼저 보낸 글", origin: "chat" });
  server.next = {
    status: 409,
    body: { error: "PARAGRAPH_PENDING", id: waiting.id },
  };
  await send.click();
  await button(block("P1"), "취소 후 다시 보내기").click();
  await expect(block("P1").locator(".edit-sent")).toHaveText("나중 글");
  assert.deepEqual(server.cancels, [waiting.id]);
  assert.equal(server.posts.length, 2);
  checks.push("a waiting proposal is cancelled and replaced on request");

  await open();
  await button(block("P1"), "수정").click();
  await typed.fill("끊긴 글");
  server.next = "abort";
  await send.click();
  await expect(block("P1").getByText("보내지 못했어요")).toBeVisible();
  await expect(typed).toHaveValue("끊긴 글");
  await send.click();
  await expect(block("P1").getByText("Mac 반영 대기")).toBeVisible();
  assert.deepEqual(server.posts[1], server.posts[0]);
  await open();
  await button(block("P1"), "수정").click();
  await typed.fill("답만 끊긴 글");
  server.next = "lost";
  await send.click();
  await expect(block("P1").getByText("Mac 반영 대기")).toBeVisible();
  assert.equal(await page.locator("textarea").count(), 0);
  assert.equal(server.posts.length, 1);
  checks.push("a lost connection resends the same request and registers once");

  await open();
  await button(block("P2"), "수정").click();
  await block("P2").getByLabel("문단 수정").fill("남겨야 할 글");
  server.outline.paragraphs = paragraphs().filter((p) => p.id !== "P2");
  await refresh();
  await expect(page.getByText("쓰던 문단이 바뀌어서")).toBeVisible();
  await expect(page.getByText("남겨야 할 글")).toBeVisible();
  server.status = 401;
  await refresh();
  await expect(page.getByText("로그인이 필요해요.")).toBeVisible();
  await expect(page.getByText("남겨야 할 글")).toBeVisible();
  assert.equal(await page.locator("[data-paragraph]").count(), 0);
  checks.push("unsent text survives a removed paragraph and a lost sign-in");

  await open({ applierOnline: false });
  await expect(
    page.getByText("Mac이 꺼져 있어요. 보내 두면 켜질 때 반영돼요"),
  ).toBeVisible();
  await open({ enabled: false });
  await expect(page.getByText("수정 기능이 꺼져 있어요")).toBeVisible();
  await expect(block("P1")).toBeVisible();
  assert.equal(await button(page, "수정").count(), 0);
  await shot("disabled");
  await open({ outline: null });
  await expect(
    page.getByText("이 글은 아직 Mac이 수정용 목록을 올리지 않았어요."),
  ).toBeVisible();
  await shot("no-outline");
  await open({ status: 500 });
  await expect(page.getByText("불러오지 못했어요.")).toBeVisible();
  server.status = 200;
  await button(page, "다시 시도").click();
  await expect(block("P1")).toBeVisible();
  checks.push("Mac offline, feature off, no list, failed read and retry");

  reset();
  await page.goto(origin + "/blog/edit");
  await page.getByRole("link", { name: /합성 원고/ }).click();
  await expect(block("P1")).toBeVisible();
  await page.route(origin + "/api/blog-reader**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        updated: now(),
        items: [
          {
            id: contentId,
            title: "합성 원고",
            label: "블로그",
            photos: 0,
            date: "2026-12-21",
            published: false,
          },
        ],
      }),
    }),
  );
  await page.getByRole("link", { name: "← 원고 보기" }).click();
  await page.getByRole("link", { name: "수정", exact: true }).click();
  await expect(block("P1")).toBeVisible();
  assert.equal(new URL(page.url()).searchParams.get("content"), contentId);
  checks.push("links between the reader, the list and the editor");

  await page.unroute(origin + "/api/blog-reader**");
  const entry = { label: "장소", date: "2026-12-21", photos: 0 };
  await page.route(origin + "/api/blog-reader**", (route) =>
    route.fulfill({
      json: route.request().url().includes("?key=")
        ? { id: "published", blocks: [] }
        : {
            updated: now(),
            items: [
              { ...entry, id: "draft", title: "작성 중", published: false, key: R1 },
              { ...entry, id: "pending", title: "기획 중", published: false },
              { ...entry, id: "published", title: "공개 글", published: true, key: R2 },
            ],
          },
    }),
  );
  await page.route(origin + "/api/recall", (route) =>
    route.fulfill({ json: { items: [{ id: "old", projectId: "published" }] } }),
  );
  await page.goto(origin + "/blog");
  await expect(page.getByRole("button", { name: "미발행 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("원고 대기 · 카드 1건")).toBeVisible();
  await expect(page.getByText("공개 글")).toHaveCount(0);
  await page.getByRole("button", { name: "검토 가능" }).click();
  await expect(page.getByText("기획 중")).toHaveCount(0);
  await page.getByRole("searchbox").fill("작성 중");
  await page.getByRole("button", { name: "발행본 1" }).click();
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await expect(page.getByText("작성 중")).toHaveCount(0);
  await page.getByText("공개 글").click();
  await expect(page.getByText("목록으로 돌아가기")).toBeVisible();
  await expect(page.getByRole("link", { name: "수정", exact: true })).toHaveCount(0);
  await page.getByText("목록으로 돌아가기").click();
  await expect(page.getByRole("button", { name: "발행본 1" })).toHaveAttribute("aria-pressed", "true");
  checks.push("blog tabs, status, count, filtered search and detail return");

  assert.deepEqual(errors, []);
  for (const check of checks) console.log("ok -", check);
  console.log("PASS: blog edit UI —", checks.length, "groups");
} finally {
  await browser.close();
}
