// Local E2E for manuscript edits: the real edit runner against a LOCAL site (loopback http
// only) and a throwaway manuscript. The app profile, Keychain and LaunchAgents are not used.
// The site needs BLOG_EDITS_ENABLED=true. Its paragraph lists are replaced by the test one,
// so never point this at a site that a real bridge also serves.
//
//   REELS_BRIDGE_URL=http://127.0.0.1:<port> REELS_BRIDGE_KEY_FILE=<0600 key file> \
//     node --import tsx scripts/mobile-briefing/blog-edits-e2e.ts [seconds=0]
//
// With seconds > 0 the runner keeps going after the checks, so the printed /blog/edit page
// can be tried by hand.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { markupFixture } from "../../tests/fixtures/markup-editor";
import { createBlogEditRunner } from "./blog-edits";
import type { RawRequest } from "./instruction-runner/api";

const base = new URL(process.env.REELS_BRIDGE_URL ?? "");
const keyFile = process.env.REELS_BRIDGE_KEY_FILE ?? "";
const seconds = Number(process.argv[2] ?? 0);
if (base.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(base.hostname))
  throw new Error("Local E2E only: REELS_BRIDGE_URL must be http on loopback");
const st = await lstat(keyFile);
if (!st.isFile() || st.mode & 0o077) throw new Error("Key file must be a private regular file");
const key = (await readFile(keyFile, "utf8")).trim();

const contentId = "blog-edits-e2e";
const log = (message: string) => console.log(new Date().toISOString(), message);
// The dev server drops identity headers and signs in with its own local cookie; a built Worker
// (npm start) has no such route and reads the header. Send both so either one works.
const signIn = await fetch(new URL("/signin-with-chatgpt", base), {
  redirect: "manual",
  signal: AbortSignal.timeout(30000),
});
await signIn.body?.cancel();
const cookie = signIn.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
const user = async (route: string, body?: unknown) => {
  const response = await fetch(new URL(route, base), {
    method: body ? "POST" : "GET",
    headers: {
      "oai-authenticated-user-id": "local-e2e",
      Origin: base.origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30000),
  });
  return { status: response.status, body: (await response.json()) as any };
};
const bridge: RawRequest = (route, init) =>
  fetch(new URL(route, base), {
    ...init,
    headers: {
      ...init.headers,
      "X-Reels-Bridge-Key": key,
      "OAI-Sites-Authorization": "Bearer " + key,
    },
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
const manuscript = () => user("/api/blog-edits?content=" + contentId);

const temp = await mkdtemp(path.join(os.tmpdir(), "blog-edits-e2e-"));
try {
  const root = path.join(temp, "bridge");
  const article = path.join(temp, "article");
  await mkdir(root);
  await mkdir(article);
  const config = await markupFixture(article);
  await writeFile(path.join(root, "blog-edits.json"), JSON.stringify({ enabled: true }));
  const runner = createBlogEditRunner({
    root,
    projects: async () => [{ id: contentId, title: "E2E", config }],
    log,
    request: bridge,
  });
  const propose = (outline: any, paragraphId: string, text: string) =>
    user("/api/blog-edits", {
      idempotencyKey: randomUUID(),
      contentId,
      baseRevision: outline.revision,
      paragraphId,
      before: outline.paragraphs.find((p: any) => p.id === paragraphId).text,
      text,
    });
  const itemOf = (reply: any, id: string) => reply.body.items.find((i: any) => i.id === id);

  // A real bridge has uploaded a snapshot before any edit, which registers the Mac. Do the same on
  // a fresh database; the empty base revision leaves an existing snapshot alone (409).
  const registered = await bridge("/api/bridge/snapshot", {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Reels-Base-Revision": "" },
    body: JSON.stringify({
      sourceId: "primary-mac",
      sourceLabel: "E2E",
      sourceRevision: "blog-edits-e2e",
      sourceUpdatedAt: new Date().toISOString(),
      contents: [],
      assets: [],
    }),
  });
  assert.ok([200, 409].includes(registered.status), "snapshot " + registered.status);

  await runner.tick();
  const first = await manuscript();
  assert.equal(first.status, 200);
  assert.equal(first.body.enabled, true, "BLOG_EDITS_ENABLED=true is needed on the local site");
  assert.equal(first.body.applierOnline, true);
  assert.equal(first.body.outline.paragraphs.length, 2);
  log("outline uploaded");

  const text = "Second line\n\nAdded at " + new Date().toISOString();
  const created = await propose(first.body.outline, "P2", text);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await runner.tick();
  assert.ok((await readFile(config.canon, "utf8")).includes(text.split("\n").at(-1)!));
  const second = await manuscript();
  const applied = itemOf(second, created.body.item.id);
  assert.equal(applied.status, "applied");
  assert.equal(applied.resultRevision, second.body.outline.revision);
  assert.equal(second.body.outline.paragraphs.length, 3);
  log("edit applied to the manuscript and shown in the new outline");

  // Someone edits the same paragraph on the Mac before the proposal arrives.
  const late = await propose(second.body.outline, "P1", "First line from the phone");
  assert.equal(late.status, 201, JSON.stringify(late.body));
  const edited = (await readFile(config.canon, "utf8")).replace("⟦First⟧¹ line", "⟦First⟧¹ line on the Mac");
  await writeFile(config.canon, edited);
  await runner.tick();
  assert.equal(await readFile(config.canon, "utf8"), edited);
  const third = await manuscript();
  const conflict = itemOf(third, late.body.item.id);
  assert.deepEqual([conflict.status, conflict.errorCode], ["conflict", "PARAGRAPH_CHANGED"]);
  log("a paragraph changed on the Mac is kept and reported as a conflict");

  if (seconds > 0) log(`open ${base.origin}/blog/edit?content=${contentId} for ${seconds}s`);
  for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    await runner.tick();
  }
  log("PASS");
} finally {
  await rm(temp, { recursive: true, force: true });
}
