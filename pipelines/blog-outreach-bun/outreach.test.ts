// bun test pipelines/blog-outreach-bun — every scenario of pipelines/blog-outreach/test_outreach.py, plus
// the port's own edges (URL and time parsing, Python-style JSON, argument rules).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb, openReadonly } from "./bun-sqlite";
import { parseArguments } from "./command";
import { clock, type Db, statements } from "./db";
import { migrations } from "./migrations";
import * as outreach from "./outreach";
import { dumps, pyFloat } from "./pyjson";

const POST = "https://blog.naver.com/example_a/223000000001";
const CANON = "https://m.blog.naver.com/example_a/223000000001";
const OTHER = "https://m.blog.naver.com/example_b/223000000002";
const here = import.meta.dir;
const pythonDir = path.resolve(here, "../blog-outreach");

const message = (text: string, key: unknown, room = "room"): Record<string, unknown> => ({ source_room: room, message_id: key, sender: "tester", message_text: text });
const scored = (url: string, total: number, extra: Record<string, unknown> = {}) => ({ post_url: url, food_score: 1, reels_score: 1, total_score: total, ...extra });

let root: string;
let file: string;
let comments: string;
let db: Db;
const opened: Db[] = [];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "outreach-bun-"));
  file = path.join(root, "data/outreach.sqlite");
  comments = path.join(root, "blog-comments.json");
  db = openDb(file);
  opened.push(db);
});
afterEach(() => {
  for (const each of opened.splice(0)) each.close();
  rmSync(root, { recursive: true, force: true });
});

function addTwo() {
  outreach.ingest(db, [message(`새 글 ${POST}?fromRss=true 보고 가요`, 1), message(OTHER, 2)]);
  outreach.score(db, [scored(POST, 9), scored(OTHER, 5)]);
}
const urls = (unscored = false) => outreach.candidates(db, comments, unscored).candidates.map((c) => c.post_url);

test("private file and repeatable migration", () => {
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  const again = openDb(file);
  opened.push(again);
  expect(again.all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version").map((row) => row.version)).toEqual([1, 2, 3, 4, 5]);
});

test("one actions table for every route, with the first contact as the origin", () => {
  addTwo();
  db.run("INSERT INTO blogs (blog_id, updated_at) VALUES ('example_c', '2026-12-01T00:00:00Z')");
  db.run("INSERT INTO actions (action_id, post_url, blog_id, selected_at, action_result) VALUES ('sent', ?, 'example_a', '2026-12-02T00:00:00Z', 'success')", CANON);
  // A neighbor request on its own has no post.
  db.run("INSERT INTO actions (action_id, origin, blog_id, selected_at, action_result, request_state) VALUES ('asked', 'incoming_comment', 'example_c', '2026-12-03T00:00:00Z', 'success', 'done')");
  // example_a wrote to us before we visited.
  db.run("INSERT INTO incoming_comments (comment_key, post_log_no, blog_id, reg_time, reg_ms, classification, status, scan_id, first_seen_at, updated_at) VALUES ('1', '1', 'example_a', 'x', ?, 'first_visit', 'answered', 's', 'x', 'x')", Date.parse("2026-12-01T00:00:00Z"));
  expect(db.all("SELECT blog_id, origin, first_at FROM blog_origins ORDER BY blog_id")).toEqual([
    { blog_id: "example_a", origin: "incoming_comment", first_at: "2026-12-01T00:00:00Z" },
    { blog_id: "example_c", origin: "incoming_comment", first_at: "2026-12-03T00:00:00Z" },
  ]);
  expect(urls()).not.toContain(CANON);
  expect(() => db.run("INSERT INTO actions (action_id, origin, blog_id, selected_at) VALUES ('bad', 'elsewhere', 'example_c', 'x')")).toThrow(/CHECK/);
});

test("migration keeps version one actions", () => {
  const old = path.join(root, "v1.sqlite");
  const raw = new Database(old);
  for (const statement of statements(migrations[0].sql)) raw.run(statement);
  raw.run("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  raw.run("INSERT INTO schema_migrations VALUES (1, '2026-11-28T00:00:00Z')");
  raw.run("INSERT INTO blogs (blog_id, updated_at) VALUES ('example_a', '2026-11-28T00:00:00Z')");
  raw.run(`INSERT INTO posts VALUES ('${CANON}', 'example_a', '223000000001', NULL, '2026-11-28T00:00:00Z')`);
  raw.run(`INSERT INTO actions (action_id, post_url, blog_id, selected_at) VALUES ('original', '${CANON}', 'example_a', '2026-11-28T00:00:00Z')`);
  raw.close();
  const upgraded = openDb(old);
  opened.push(upgraded);
  const [action] = outreach.exportRows(upgraded, "actions");
  expect([action.action_id, action.action_result, action.neighbor_status]).toEqual(["original", "pending", null]);
});

test("ingest is idempotent and reports unresolved links", () => {
  const items = [message(`${POST} 그리고 ${CANON}`, 1), message("https://naver.me/abc123", 2)];
  const first = outreach.ingest(db, items);
  expect([first.messages_new, first.posts_new, first.without_post]).toEqual([2, 1, 1]);
  expect(first.short_links).toEqual(["https://naver.me/abc123"]);
  const second = outreach.ingest(db, items);
  expect([second.messages_new, second.posts_new]).toEqual([0, 0]);
  expect(urls(true)).toEqual([CANON]);
});

test("ranking, filters and exclusions", () => {
  addTwo();
  expect(urls()).toEqual([CANON, OTHER]);
  outreach.score(db, [scored(POST, 9, { is_ad_spam: true })]);
  expect(urls()).toEqual([OTHER]);
  outreach.score(db, [scored(POST, 9, { neighbor_status: "mutual" })]);
  expect(urls()).toEqual([OTHER]);
  writeFileSync(comments, JSON.stringify({ comments: [{ blogId: "example_b", status: "posted" }] }));
  expect(urls()).toEqual([]);
  expect(() => outreach.select(db, comments, OTHER)).toThrow(outreach.Rejected);
  writeFileSync(comments, "broken");
  expect(() => urls()).toThrow(/./);
});

test("drafts do not count as comments, and a missing history is empty", () => {
  addTwo();
  writeFileSync(comments, JSON.stringify({ comments: [{ status: "draft" }, { blogId: "example_a", status: "draft" }] }));
  expect(urls()).toEqual([CANON, OTHER]);
  writeFileSync(comments, JSON.stringify({ comments: {} }));
  expect(() => urls()).toThrow("blog comment history must contain an array");
  writeFileSync(comments, JSON.stringify({ comments: [{ blogId: "x" }] }));
  expect(() => urls()).toThrow("'status'");
  rmSync(comments);
  expect(urls()).toEqual([CANON, OTHER]);
});

test("selection blocks a second pick until it failed", () => {
  addTwo();
  let action = outreach.select(db, comments, POST).action_id;
  expect(() => outreach.select(db, comments, POST)).toThrow(outreach.Rejected);
  outreach.finish(db, action, "failed");
  expect(urls()).toContain(CANON);
  const released = action;
  action = outreach.select(db, comments, POST).action_id;
  expect(() => outreach.finish(db, released, "success")).toThrow(outreach.Rejected);
  outreach.finish(db, action, "success", "잘 봤어요", "requested");
  expect(() => outreach.finish(db, action, "failed")).toThrow(outreach.Rejected);
  outreach.score(db, [scored(POST, 10, { neighbor_status: "unknown" })]);
  expect(db.get<{ neighbor_status: string }>("SELECT neighbor_status FROM blogs WHERE blog_id = 'example_a'")!.neighbor_status).toBe("requested");
  expect(urls()).toEqual([OTHER]);
});

test("requested neighbors keep their request date and move to a persistent blacklist after seven days", () => {
  try {
    clock.now = () => Date.parse("2026-11-01T00:00:00Z");
    outreach.setNeighbor(db, "stale-request", "requested");
    const original = db.get<{ request_sent_at: string }>("SELECT request_sent_at FROM blogs WHERE blog_id = 'stale-request'")!.request_sent_at;

    clock.now = () => Date.parse("2026-11-07T23:59:59Z");
    outreach.setNeighbor(db, "stale-request", "requested", true);
    expect(db.get<{ request_sent_at: string }>("SELECT request_sent_at FROM blogs WHERE blog_id = 'stale-request'")!.request_sent_at).toBe(original);
    expect(outreach.blacklistExpiredRequests(db)).toEqual([]);

    clock.now = () => Date.parse("2026-11-08T00:00:00Z");
    expect(outreach.blacklistExpiredRequests(db)).toEqual(["stale-request"]);
    expect(db.get<{ blacklisted_at: string; blacklist_reason: string; neighbor_status: string }>(
      "SELECT blacklisted_at, blacklist_reason, neighbor_status FROM blogs WHERE blog_id = 'stale-request'",
    )).toEqual({ blacklisted_at: "2026-11-08T00:00:00Z", blacklist_reason: "서이추 신청 후 7일 이상 수락 대기", neighbor_status: "requested" });
    expect(outreach.exportRows(db, "blacklist").map((row) => row.blog_id)).toEqual(["stale-request"]);
  } finally {
    clock.now = () => Date.now();
  }
});

test("a released result needs partial when anything reached Naver", () => {
  addTwo();
  const action = outreach.select(db, comments, POST).action_id;
  expect(() => outreach.finish(db, action, "failed", "댓글")).toThrow("use partial when any external activity succeeded");
  expect(() => outreach.finish(db, action, "skipped", null, "requested")).toThrow("use partial");
  outreach.finish(db, action, "partial", null, "requested");
  expect(() => outreach.finish(db, action, "unknown")).toThrow("cannot downgrade");
  outreach.finish(db, action, "success");
  expect(() => outreach.finish(db, "nope", "success")).toThrow("unknown action_id");
});

test("a bad batch writes nothing", () => {
  addTwo();
  expect(() => outreach.score(db, [scored(POST, 1), scored("https://example.com/x", 1)])).toThrow(outreach.Rejected);
  expect(db.get<{ total_score: number }>("SELECT total_score FROM scores WHERE post_url = ?", CANON)!.total_score).toBe(9);
  expect(() => outreach.ingest(db, [message("ok", 9), { source_room: " ", message_text: "x" }])).toThrow(outreach.Rejected);
  expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM messages")!.n).toBe(2);
});

test("score validation matches outreach.py", () => {
  addTwo();
  expect(() => outreach.score(db, [scored(POST, 1, { is_ad_spam: 1 })])).toThrow("is_ad_spam must be a boolean");
  expect(() => outreach.score(db, [scored(POST, 1, { is_ad_spam: null })])).toThrow("is_ad_spam must be a boolean");
  expect(() => outreach.score(db, [{ ...scored(POST, 1), total_score: true }])).toThrow("scores must be finite numbers");
  expect(() => outreach.score(db, [{ post_url: POST, food_score: 1, reels_score: 1 }])).toThrow("'total_score'");
  expect(() => outreach.score(db, [scored("https://blog.naver.com/example_c/1", 1)])).toThrow("unknown post, ingest it first");
  expect(() => outreach.score(db, [scored(POST, 1, { status: "nope" })])).toThrow(/CHECK constraint failed/);
  outreach.score(db, [scored(POST, 1, { status: "hold" })]);
  expect(urls()).toEqual([OTHER]);
});

test("export is read only and leaves out chat and comment text", () => {
  addTwo();
  const action = outreach.select(db, comments, POST).action_id;
  outreach.finish(db, action, "success", "비공개 댓글");
  const readonly = openReadonly(file);
  opened.push(readonly);
  const data = dumps([...outreach.exportRows(readonly, "posts"), ...outreach.exportRows(readonly, "actions")]);
  for (const text of ["tester", "보고 가요", "비공개 댓글"]) expect(data).not.toContain(text);
  expect(() => readonly.run("DELETE FROM actions")).toThrow(/readonly/);
});

test("post URLs reduce to the app's canonical form", () => {
  expect(outreach.parsePost(`  ${POST}). `)).toEqual([CANON, "example_a", "223000000001"]);
  expect(outreach.parsePost("https://blog.naver.com/PostView.naver?blogId=example_a&logNo=223000000001")).toEqual([CANON, "example_a", "223000000001"]);
  expect(outreach.parsePost("HTTPS://m.blog.naver.com/example_a/223000000001/")).toEqual([CANON, "example_a", "223000000001"]);
  for (const bad of ["https://Blog.naver.com/a/1", "ftp://blog.naver.com/a/1", "https://blog.naver.com/a/b", "https://blog.naver.com/a/1/2", `https://blog.naver.com/${"a".repeat(65)}/1`, "https://blog.naver.com/a/123456789012345678901"])
    expect(outreach.parsePost(bad)).toBeNull();
});

test("timestamps need a timezone and become UTC seconds", () => {
  expect(outreach.timestamp("2026-11-28T09:00:00+09:00")).toBe("2026-11-28T00:00:00Z");
  expect(outreach.timestamp("2026-11-28T00:00:00.999Z")).toBe("2026-11-28T00:00:00Z");
  expect(outreach.timestamp("2026-11-28 23:30+0930")).toBe("2026-11-28T14:00:00Z");
  expect(outreach.timestamp(null)).toBeNull();
  expect(() => outreach.timestamp("2026-11-28T09:00:00")).toThrow("timestamp must include a timezone");
  expect(() => outreach.timestamp("2026-02-30T00:00:00Z")).toThrow("Invalid isoformat string");
  expect(() => outreach.timestamp(5)).toThrow(outreach.Rejected);
});

test("JSON reads like Python's json.dumps", () => {
  expect(dumps({ ok: true, data: { total_score: 9, n: 2, s: "가\n", none: null, list: [1, 2.5] } })).toBe(
    '{"ok": true, "data": {"total_score": 9.0, "n": 2, "s": "가\\n", "none": null, "list": [1, 2.5]}}',
  );
  expect([1e16, 1.5e-5, 0.0001, 123.456, -0, 2 ** 60].map(pyFloat)).toEqual(["1e+16", "1.5e-05", "0.0001", "123.456", "-0.0", "1.152921504606847e+18"]);
});

test("arguments follow argparse, with global options also after the command", () => {
  expect(parseArguments(["--db", "x", "candidates", "--lim", "-3"]).values).toEqual({ db: "x", limit: -3 });
  expect(parseArguments(["init", "--db=y"]).values).toEqual({ db: "y" });
  expect(parseArguments(["finish", "--action-id", "a", "--result", "failed"]).command).toBe("result");
  expect(parseArguments(["export", "posts"]).positional).toBe("posts");
  for (const bad of [[], ["nope"], ["select"], ["result", "--action-id", "a", "--result", "done"], ["candidates", "--limit", "x"], ["init", "extra"], ["result", "--note", "--x"]])
    expect(() => parseArguments(bad)).toThrow();
});

test("start takes its slot as the argument, --at or --scheduled-at, but only once", () => {
  const slot = "2026-11-30T09:30:00+09:00";
  for (const argv of [["start", slot], ["start", "--at", slot], ["start", `--scheduled-at=${slot}`], ["--db", "x", "start", "--scheduled-at", slot]])
    expect(parseArguments(argv).positionals).toEqual([slot]);
  for (const bad of [["start"], ["start", slot, "--at", slot], ["start", "--at", slot, "--scheduled-at", slot]])
    expect(() => parseArguments(bad)).toThrow();
});

test("start still takes --no-jitter beside the slot (ignored, for older callers); other commands do not", () => {
  const slot = "2026-11-30T09:30:00+09:00";
  for (const argv of [["start", slot, "--no-jitter"], ["start", "--no-jitter", "--scheduled-at", slot]]) {
    const parsed = parseArguments(argv);
    expect([parsed.positionals, parsed.values["no-jitter"]]).toEqual([[slot], true]);
  }
  expect(() => parseArguments(["vote", "t", "54E", "--no-jitter"])).toThrow();
});

test("embedded migrations are the Python files byte for byte", () => {
  if (!existsSync(path.join(pythonDir, "migrations"))) return;
  // The Python pipeline retired at version 3; later versions exist only here.
  for (const migration of migrations.filter((each) => each.version <= 3))
    expect(migration.sql).toBe(readFileSync(path.join(pythonDir, "migrations", migration.name), "utf8"));
});

test("CLI with a separate profile and stdin", () => {
  const profile = path.join(root, "test-profile");
  const env: Record<string, string | undefined> = { ...process.env, REELS_USER_DATA: profile, HOME: root };
  delete env.REELS_OUTREACH_DB;
  const cli = (args: string[], body?: unknown) => {
    const result = spawnSync(process.execPath, [path.join(here, "cli.ts"), ...args], {
      input: body === undefined ? "" : JSON.stringify(body), env, encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").length).toBe(2);
    return JSON.parse(result.stdout).data;
  };
  expect(cli(["init"]).db).toBe(path.join(profile, "blog-outreach/outreach.sqlite"));
  const item = message(`${POST} https://naver.me/short`, 1);
  delete item.message_id;
  item.sent_at = "2026-11-28T09:00:00+09:00";
  expect(cli(["ingest"], [item]).short_links).toEqual(["https://naver.me/short"]);
  expect(cli(["ingest"], [{ ...item, sent_at: "2026-11-28T00:00:00Z" }]).messages_new).toBe(0);
  cli(["score"], [scored(POST, 3)]);
  expect(cli(["candidates", "--limit", "1"]).total).toBe(1);
  const action = cli(["select", "--post-url", POST]);
  writeFileSync(path.join(root, "comment.txt"), "  잘 봤어요\n");
  cli(["result", "--action-id", action.action_id, "--result", "success", "--neighbor-status", "requested", "--comment-file", path.join(root, "comment.txt")]);
  const exported = spawnSync(process.execPath, [path.join(here, "cli.ts"), "export", "actions"], { env, encoding: "utf8" });
  expect(JSON.parse(exported.stdout).neighbor_status).toBe("requested");
  const stored = openReadonly(path.join(profile, "blog-outreach/outreach.sqlite"));
  opened.push(stored);
  expect(stored.get<{ comment_text: string }>("SELECT comment_text FROM actions")!.comment_text).toBe("잘 봤어요");

  const rejected = spawnSync(process.execPath, [path.join(here, "cli.ts"), "select", "--post-url", "https://example.com/x"], { env, encoding: "utf8" });
  expect(rejected.status).toBe(1);
  expect(rejected.stdout).toBe('{"ok": false, "error": "Rejected: not a Naver blog post URL"}\n');
  const usage = spawnSync(process.execPath, [path.join(here, "cli.ts"), "select"], { env, encoding: "utf8" });
  expect([usage.status, usage.stdout]).toEqual([2, ""]);
  expect(usage.stderr).toContain("the following arguments are required: --post-url");
});
