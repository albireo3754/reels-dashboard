import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const here = import.meta.dir;
const pythonDir = path.resolve(here, "../blog-outreach");
const python = process.env.REELS_TEST_PYTHON || path.join(homedir(), ".local/share/automation-python/runtime/bin/python3");
const pythonPipelineAvailable = existsSync(python) && existsSync(path.join(pythonDir, "outreach.py")) && existsSync(path.join(pythonDir, "export.py"));

const POST_A = "https://blog.naver.com/example_a/223000000001";
const POST_B = "https://m.blog.naver.com/example_b/223000000002";
const POST_C = "https://blog.naver.com/PostView.naver?blogId=example_c&logNo=223000000003";
const messages = [
  { source_room: "방", message_id: 1, sender: "tester", message_text: `새 글 ${POST_A}?fromRss=true 보고 가요` },
  { source_room: "방", sender: "tester", sent_at: "2026-11-28T09:00:00+09:00", message_text: `${POST_B} https://naver.me/short1` },
  { source_room: "방", message_id: "m-3", message_text: "주소 없음 https://naver.me/short2" },
  { source_room: "다른 방", message_id: 1, message_text: "확인", post_url: POST_C, title: "제목 \"따옴표\"" },
];
const scores = [
  { post_url: POST_A, food_score: 3, reels_score: 2.5, total_score: 9 },
  { post_url: POST_B, food_score: 1, reels_score: 1, total_score: 7.25, reason: "이유" },
  { post_url: POST_C, food_score: 0, reels_score: 0, total_score: 1e-5, is_ad_spam: false },
];

let root: string;
let db: string;
let comments: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "outreach-compat-"));
  db = path.join(root, "outreach.sqlite");
  comments = path.join(root, "blog-comments.json");
  writeFileSync(comments, JSON.stringify({ comments: [{ blogId: "example_c", status: "draft" }] }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Run = (args: string[], input?: unknown) => { status: number | null; stdout: string; stderr: string };
const env = () => {
  const values: Record<string, string | undefined> = { ...process.env, REELS_USER_DATA: path.join(root, "profile"), HOME: root, PYTHONDONTWRITEBYTECODE: "1" };
  delete values.REELS_OUTREACH_DB;
  return values;
};
const spawn = (command: string, args: string[], input?: unknown) => {
  const result = spawnSync(command, args, { input: input === undefined ? "" : JSON.stringify(input), env: env(), encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};
const globalOptionsThenCommand = (command: string, rest: string[]) => ["--db", db, "--comments", comments, command, ...rest];
const py: Run = ([command, ...rest], input) =>
  command === "export"
    ? spawn(python, ["-B", path.join(pythonDir, "export.py"), "--db", db, ...rest])
    : spawn(python, ["-B", path.join(pythonDir, "outreach.py"), ...globalOptionsThenCommand(command, rest)], input);
const bun: Run = ([command, ...rest], input) =>
  spawn(process.execPath, [path.join(here, "cli.ts"), ...globalOptionsThenCommand(command, rest)], input);

function ok(run: Run, args: string[], input?: unknown) {
  const result = run(args, input);
  expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
  return result.stdout;
}
const data = (run: Run, args: string[], input?: unknown) => JSON.parse(ok(run, args, input)).data;

function printSameBytesInBoth(args: string[]) {
  const fromPython = ok(py, args);
  expect(ok(bun, args)).toBe(fromPython);
  return fromPython;
}

function continueIn(writer: Run, reader: Run) {
  printSameBytesInBoth(["init"]);
  const everythingAlreadyStored = { messages_new: 0, posts_new: 0, without_post: 1, short_links: ["https://naver.me/short1", "https://naver.me/short2"] };
  expect(data(reader, ["ingest"], messages)).toEqual(everythingAlreadyStored);
  printSameBytesInBoth(["candidates"]);
  printSameBytesInBoth(["candidates", "--unscored"]);
  const picked = data(reader, ["select", "--post-url", POST_A]);
  expect(picked.blog_id).toBe("example_a");
  printSameBytesInBoth(["candidates"]);
  const writerRepickOfPendingPost = writer(["select", "--post-url", POST_A]);
  expect(writerRepickOfPendingPost.status).toBe(1);
  expect(writerRepickOfPendingPost.stdout).toBe(reader(["select", "--post-url", POST_A]).stdout);
  writeFileSync(path.join(root, "comment.txt"), "잘 봤어요\n");
  expect(data(writer, ["result", "--action-id", picked.action_id, "--result", "success", "--comment-file", path.join(root, "comment.txt"), "--neighbor-status", "requested"]))
    .toEqual({ action_id: picked.action_id, action_result: "success" });
  printSameBytesInBoth(["candidates"]);
  data(reader, ["neighbor", "--blog-id", "example_b", "--status", "mutual"]);
  expect(JSON.parse(printSameBytesInBoth(["candidates"])).data).toEqual({ total: 1, candidates: [expect.objectContaining({ blog_id: "example_c" })] });
  writeFileSync(comments, JSON.stringify({ comments: [{ blogId: "example_c", status: "posted" }] }));
  expect(JSON.parse(printSameBytesInBoth(["candidates"])).data.total).toBe(0);
  printSameBytesInBoth(["export", "posts"]);
  printSameBytesInBoth(["export", "actions"]);
}

test.skipIf(!pythonPipelineAvailable)("a database Python wrote continues in Bun", () => {
  data(py, ["init"]);
  data(py, ["ingest"], messages);
  data(py, ["score"], scores);
  continueIn(py, bun);
});

test.skipIf(!pythonPipelineAvailable)("a database Bun wrote continues in Python", () => {
  data(bun, ["init"]);
  data(bun, ["ingest"], messages);
  data(bun, ["score"], scores);
  continueIn(bun, py);
});

test.skipIf(!pythonPipelineAvailable)("rejections print the same line in both runtimes", () => {
  data(py, ["init"]);
  data(py, ["ingest"], messages);
  for (const [args, input] of [
    [["score"], [{ post_url: "https://example.com/x", food_score: 1, reels_score: 1, total_score: 1 }]],
    [["score"], [{ post_url: POST_A, food_score: 1, reels_score: 1, total_score: 1, is_ad_spam: 1 }]],
    [["score"], [{ post_url: POST_A, food_score: 1, reels_score: 1 }]],
    [["ingest"], [{ source_room: "", message_text: "x" }]],
    [["ingest"], [{ source_room: "a", message_text: "x", sent_at: "2026-11-28T09:00:00" }]],
    [["ingest"], { not: "a list" }],
    [["select", "--post-url", POST_A]],
    [["result", "--action-id", "nope", "--result", "success"]],
    [["neighbor", "--blog-id", "bad id", "--status", "none"]],
  ] as [string[], unknown][]) {
    const fromPython = py(args, input);
    const fromBun = bun(args, input);
    expect([fromBun.status, fromBun.stdout]).toEqual([fromPython.status, fromPython.stdout]);
    expect(fromBun.status).toBe(1);
  }
});
