import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fixture, reference } from "./warehouse-fixtures";
import { buildCompletionSpec } from "../../src/agent/cli/completion";
import { builtins, run } from "../../src/agent/cli/run";
import { createAgentDispatch, type AgentPorts } from "../../src/agent/tools";
import { BlogComments } from "../../src/backend/blog/blog-comments";
import { ContentLibrary } from "../../src/backend/content";
import { LocalStore } from "../../src/backend/storage/local-store";
import { closeProfileStores, storeFileOf, UnifiedStore } from "../../src/backend/storage/unified-store";
import { AgentSession } from "../../src/domain/editing/agent-session";
import { startAgentSocket } from "../../src/middleware/agent/agent-socket";

// What programs outside this repository read from `reels`: scheduled jobs, sync scripts and workflows that nobody
// watches. A field, name or flag here is added to, never renamed or removed. Everything runs on a temporary profile
// against the real stores and dispatch, so a renamed field fails here and not in a night run.

const main = path.resolve("src/agent/cli/main.ts");

async function temporaryRoot(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-contract-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** One command, read the way the callers read it: the last line of stdout is the JSON document. */
async function reels(root: string, args: string[], input?: unknown, env: NodeJS.ProcessEnv = {}) {
  let stdout = "";
  const code = await run(args, {
    stdin: () => Readable.from(input === undefined ? [] : [JSON.stringify(input)]),
    stdout: (text) => (stdout += text),
    stderr: () => {},
    env: { REELS_USER_DATA: root, ...env },
    cwd: () => root,
    script: main,
  });
  const lines = stdout.trimEnd().split("\n");
  assert.equal(lines.length, 1, "stdout is one line");
  const document = JSON.parse(lines.at(-1)!);
  assert.equal(document.ok, code === 0, "ok says what the exit code says");
  return { code, document, stdout };
}

/** The app's side of the socket with real content and comment stores on `root`. */
async function openApp(t: TestContext, root: string) {
  const store = new LocalStore(root);
  await store.initialize();
  const dispatch = createAgentDispatch({
    session: new AgentSession(),
    content: new ContentLibrary(store),
    blogComments: new BlogComments(store),
    dashboard: () => store.load(),
  } as unknown as AgentPorts);
  t.after(await startAgentSocket(root, dispatch));
  return (await store.load()).updatedAt;
}

const content = (file: string) => ({
  id: "content:sample",
  title: "Sample",
  date: "2026-11-02",
  dateBasis: "capture",
  localNotes: "",
  stage: "captured",
  nextAction: "",
  publicURL: "",
  resources: [{ role: "footage", path: file, label: "source" }],
});

async function cardRoundTrip(t: TestContext, root: string) {
  const footage = path.join(root, "clip.mov");
  await writeFile(footage, "synthetic");
  const expectedUpdatedAt = await openApp(t, root);
  const saved = await reels(root, ["upsert-content", "--input", "-"], { content: content(footage), expectedUpdatedAt });
  assert.equal(saved.code, 0, saved.stdout);

  const first = await reels(root, ["get-content", "--input", "-"], { projectId: "content:sample" });
  assert.equal(first.document.data.project.id, "content:sample");
  assert.deepEqual(first.document.data.project.resources.map((resource: { path: string }) => resource.path), [footage]);
  const published = {
    channel: "blog",
    status: "published",
    url: "https://m.blog.naver.com/demo_blog/123",
    publishedAt: "2026-11-03",
  };
  const updated = await reels(root, ["set-publication", "--input", "-"], {
    projectId: "content:sample",
    expectedUpdatedAt: first.document.data.updatedAt,
    ...published,
  });
  assert.equal(updated.code, 0, updated.stdout);
  const booked = { channel: "instagram", status: "scheduled", scheduledAt: "2026-11-04T09:00:00+09:00" };
  const revision = (await reels(root, ["get-content", "--project-id", "content:sample"])).document.data.updatedAt;
  await reels(root, ["set-publication", "--input", "-"], {
    projectId: "content:sample",
    expectedUpdatedAt: revision,
    ...booked,
  });
  const { publications } = (await reels(root, ["get-content", "--project-id", "content:sample"])).document.data.project;
  for (const expected of [published, booked])
    assert.partialDeepStrictEqual(
      publications.find(({ channel }: { channel: string }) => channel === expected.channel),
      expected,
    );

  // The callers look for this word anywhere in `error` before they read again and repeat the write.
  const stale = await reels(root, ["set-publication", "--input", "-"], {
    projectId: "content:sample",
    expectedUpdatedAt: first.document.data.updatedAt,
    ...published,
  });
  assert.notEqual(stale.code, 0);
  assert.equal(stale.document.error.code, "STALE_DASHBOARD");
  assert.match(JSON.stringify(stale.document.error), /STALE_DASHBOARD/);
}

test("a card is written from stdin with camelCase keys and read back by the paths the sync scripts use", async (t) =>
  cardRoundTrip(t, await temporaryRoot(t)));

test("the same card calls answer alike on the unified store", async (t) => {
  const root = await temporaryRoot(t);
  UnifiedStore.open(storeFileOf(root), { create: true }).close();
  t.after(closeProfileStores);
  await cardRoundTrip(t, root);
});

test("a blog comment is recorded from stdin and found by its post", async (t) => {
  const root = await temporaryRoot(t);
  await openApp(t, root);
  const postUrl = "https://m.blog.naver.com/demo_blog/123";
  const created = await reels(root, ["create-blog-comment", "--input", "-"], {
    postUrl,
    postTitle: "Sample",
    status: "posted",
    text: "Synthetic comment",
    postedAt: "2026-11-03",
  });
  assert.equal(created.code, 0, created.stdout);
  const { comments } = (await reels(root, ["list-blog-comments", "--post-url", postUrl])).document.data;
  assert.deepEqual(
    comments.map(({ postUrl, status }: Record<string, string>) => ({ postUrl, status })),
    [{ postUrl, status: "posted" }],
  );
});

test("a failure is ok false with a code, whether or not the app is there", async (t) => {
  const root = await temporaryRoot(t);
  for (const args of [["nope"], ["get-content"], ["get-content", "--project-id", "sample"], ["warehouse", "nope"]]) {
    const { code, document } = await reels(root, args);
    assert.notEqual(code, 0);
    assert.match(document.error.code, /^[A-Z][A-Z_]+$/);
  }
});

test("reels tools names each tool, its command and its summary", async (t) => {
  const { data } = (await reels(await temporaryRoot(t), ["tools"])).document;
  assert.ok(data.tools.length > 100);
  for (const { name, command, summary } of data.tools) {
    assert.match(name, /^reels_[a-z_]+$/);
    assert.equal(command, `reels ${name.slice("reels_".length).replaceAll("_", "-")}`);
    assert.ok(summary);
  }
});

test("collect-instagram-insights names the snapshot file it wrote", async (t) => {
  const root = await temporaryRoot(t);
  const tokenFile = path.join(root, "test-credential");
  await writeFile(tokenFile, "synthetic-private-token-" + "x".repeat(60), { mode: 0o600 });
  await writeFile(
    path.join(root, "instagram-connection.json"),
    JSON.stringify({ username: "creator_demo", login: "unified", tokenFile, topics: {} }),
    { mode: 0o600 },
  );
  t.mock.method(globalThis, "fetch", async (input: string | URL) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/assigned_instagram_accounts"))
      return Response.json({ data: [{ id: "1", username: "creator_demo" }] });
    if (url.pathname.endsWith("/1")) return Response.json({ id: "1", username: "creator_demo" });
    if (url.pathname.endsWith("/media"))
      return Response.json({
        data: [
          {
            id: "2",
            permalink: "https://www.instagram.com/reel/Synthetic/",
            timestamp: "2026-11-01T00:00:00Z",
            media_type: "VIDEO",
            media_product_type: "REELS",
          },
        ],
      });
    const names = url.searchParams.get("metric")!.split(",");
    return Response.json({ data: names.map((name) => ({ name, values: [{ value: 250 }] })) });
  });
  const { code, document, stdout } = await reels(root, ["collect-instagram-insights", "--source", "scheduled"]);
  assert.equal(code, 0, stdout);
  const { snapshotId } = document.data;
  const snapshot = JSON.parse(await readFile(path.join(root, "instagram-snapshots", `${snapshotId}.json`), "utf8"));
  assert.equal(snapshot.id, snapshotId);
});

test("warehouse search and query answer with results and rows", async () => {
  const f = fixture();
  try {
    const env = { REELS_WAREHOUSE_PATH: f.dbPath, PATH: process.env.PATH };
    const entry = reference();
    const details = { creator_handle: "creator_demo", structure_pattern: "list", photo_count: 12, word_count: 800 };
    Object.assign(entry.reference, details);
    assert.equal((await reels(f.profile, ["warehouse", "sync"], undefined, env)).code, 0);
    assert.equal((await reels(f.profile, ["warehouse", "ingest-ref", "--stdin"], entry, env)).code, 0);
    const search = ["warehouse", "search", "초밥", "--ownership", "reference", "--include", "metadata", "--limit", "3"];
    const { results } = (await reels(f.profile, search, undefined, env)).document.data;
    assert.equal(results.length, 1);
    const { title, source_url } = entry.reference;
    assert.partialDeepStrictEqual(results[0].metadata, { title, source_url, ...details });
    const sql = "SELECT (SELECT count(*) FROM fact_content_metrics) metrics, count(*) items FROM dim_content_items";
    const { rows } = (await reels(f.profile, ["warehouse", "query", sql], undefined, env)).document.data;
    assert.deepEqual(Object.keys(rows[0]), ["metrics", "items"]);
  } finally {
    f.cleanup();
  }
});

/** The real entry as its own process: blog-outreach hands its stdout to bun. */
function spawnReels(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number | null; stdout: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", main, ...args], { env, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.on("close", (code) => resolve({ code, stdout }));
  });
}

test("blog-outreach passes the scheduler's arguments and the four plain outputs through untouched", async (t) => {
  const root = await temporaryRoot(t);
  const bun = path.join(root, "bun");
  await writeFile(
    bun,
    '#!/bin/sh\nshift\nfor argument do printf "%s\\n" "$argument"; done > "$FAKE_DIR/args"\ncat "$FAKE_DIR/output"\nexit "$FAKE_EXIT"\n',
    { mode: 0o755 },
  );
  const token = "0123456789abcdef01234567";
  const calls: [string[], string, number][] = [
    [["start", "2026-11-28T14:00:00+09:00", "--no-jitter"], `{"vote": "${token}", "posts": [{"id": 1}]}\n`, 0],
    [["start", "--scheduled-at", "2026-11-28T14:00:00+09:00"], "확인 필요: 후보 없음\n", 0],
    [["grade", token], '{"ok": true, "grades": "54E 00H"}\n', 0],
    [["vote", token, "54E", "00H"], "Aside 시작 실패(세션 없음)\n", 1],
    [["neighbor-sync", "--only", "a_blog,b_blog"], '{"ok": true, "seen": {"mutual": 1}, "changes": {"mutual": 0, "none": 0}}\n', 0],
  ];
  for (const [args, output, exit] of calls) {
    await writeFile(path.join(root, "output"), output);
    const env = { PATH: "/usr/bin:/bin", HOME: root, REELS_USER_DATA: root, REELS_BUN: bun, FAKE_DIR: root };
    const result = await spawnReels(["blog-outreach", ...args], { ...env, FAKE_EXIT: String(exit) });
    assert.deepEqual(result, { code: exit, stdout: output }, args.join(" "));
    assert.deepEqual((await readFile(path.join(root, "args"), "utf8")).trimEnd().split("\n"), args);
  }
});

const realBun = [process.env.REELS_BUN, path.join(homedir(), ".bun/bin/bun")].find((file) => file && existsSync(file));
test("the records print the fields the scheduler reads", { skip: !realBun && "bun not installed" }, async (t) => {
  const root = await temporaryRoot(t);
  const env = { PATH: "/usr/bin:/bin", HOME: root, REELS_USER_DATA: root, REELS_BUN: realBun };
  // start and vote need the chat room; pipelines/blog-outreach-bun tests their ballot and sentences.
  const grade = JSON.parse((await spawnReels(["blog-outreach", "grade", "nothex"], env)).stdout);
  assert.equal(grade.ok, false);
  const read = path.join(root, "read.txt");
  await writeFile(read, JSON.stringify({ mutual: ["a_blog"], requested: [], complete: false, note: null }));
  const sync = await spawnReels(["blog-outreach", "neighbor-sync", "--dry-run", "--from-file", read], env);
  const summary = JSON.parse(sync.stdout);
  assert.equal(summary.ok, true);
  assert.equal(summary.seen.mutual, 1);
  assert.equal(typeof summary.changes.mutual, "number");
  assert.equal(typeof summary.changes.none, "number");
  assert.ok(Array.isArray(summary.to_mutual) && Array.isArray(summary.unverified));
  assert.ok(summary.checks);
  const failed = JSON.parse((await spawnReels(["blog-outreach", "neighbor-sync", "--from-file", "/nonexistent"], env)).stdout);
  assert.equal(failed.ok, false);
  assert.ok(failed.error);
});

test("every command and flag that runs unattended is still there", () => {
  const unattended = [
    "status",
    "get-app-state",
    "list-projects",
    "get-content",
    "upsert-content",
    "set-publication --input",
    "list-blog-comments --post-url",
    "create-blog-comment --input",
    "photos-status",
    "photos-index --date",
    "photos-groups --level",
    "autopilot tick --refresh-only",
    "autopilot inbox",
    "autopilot resolve",
    "autopilot connect-linear",
    "blog-outreach start",
    "blog-outreach grade",
    "blog-outreach vote",
    "blog-outreach neighbor-sync",
    "blog-outreach export actions",
    "collect-instagram-insights --source",
    "warehouse sync",
    "warehouse query",
    "warehouse search --channel --ownership --include --limit",
    "scan-orphan-edits",
    "merge-projects",
    "tools --group",
  ];
  const { commands } = buildCompletionSpec("", builtins);
  for (const line of unattended) {
    const [name, ...words] = line.split(" ");
    const command = commands.find(({ names }) => names.includes(name));
    assert.ok(command, name);
    for (const word of words) assert.ok(command.words.includes(word), line);
  }
});
