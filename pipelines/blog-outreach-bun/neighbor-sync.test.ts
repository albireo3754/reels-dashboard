import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "./bun-sqlite";
import { isoSeconds } from "./db";
import type { Db } from "./db";
import { lockFile, tryAsideLock } from "./aside-lock";
import { LOCK_WAIT_MS, neighborSyncMain, neighborTask, parseSync, plan } from "./neighbor-sync";
import * as outreach from "./outreach";
import * as w from "./workflow";

const here = import.meta.dir;
let root: string;
let dbFile: string;
let db: Db;
let calls: string[][];
let answerOnceQueueIsEmpty: w.ExecResult;
let queuedAnswers: w.ExecResult[];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "outreach-sync-"));
  dbFile = path.join(root, "outreach.sqlite");
  db = openDb(dbFile);
  for (const [blog, status] of [["a_mutual", "mutual"], ["b_req", "requested"], ["c_req", "requested"], ["d_none", "none"]]) outreach.setNeighbor(db, blog, status);
  calls = [];
  queuedAnswers = [];
  answerOnceQueueIsEmpty = { code: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const deps = (config: Partial<w.WorkflowConfig> = {}): w.Deps => ({
  env: {},
  dbFile,
  commentsFile: path.join(root, "blog-comments.json"),
  open: openDb,
  config: { file: "cfg", kakaoCli: "/fake/kakao", asideCli: "/fake/aside", naverBlogId: "example_owner", asideProfile: "profile", asideModelFile: "/m", model: "test-model", fallbackModel: "fallback-model", ...config },
  now: () => Date.now(),
  sleep: async () => {},
  exec: async (argv) => {
    calls.push(argv);
    return queuedAnswers.length ? queuedAnswers.shift()! : answerOnceQueueIsEmpty;
  },
  httpGet: async () => {
    throw new Error("live HTTP");
  },
  tokenHex: () => "0".repeat(24),
  reels: ["/fake/reels"],
});
const line = (data: Record<string, unknown>) => JSON.stringify(data);
const statuses = () => Object.fromEntries(db.all<{ blog_id: string; neighbor_status: string }>("SELECT blog_id, neighbor_status FROM blogs ORDER BY blog_id").map((row) => [row.blog_id, row.neighbor_status]));
async function sync(options: { dryRun?: boolean; fromFile?: string }, config: Partial<w.WorkflowConfig> = {}) {
  let out = "";
  const code = await neighborSyncMain({ dryRun: options.dryRun ?? false, fromFile: options.fromFile }, deps(config), (text) => (out += text));
  return { code, out: JSON.parse(out) };
}
function saved(text: string) {
  const file = path.join(root, "aside.txt");
  writeFileSync(file, text);
  return file;
}

test("the last {\"mutual\" line is read; requested drops mutual ids; a count mismatch is incomplete", () => {
  const output = [
    "도구 로그 {\"mutual\": [\"ignored\"]}",
    "  " + line({ mutual: ["x"], requested: [], complete: true }),
    line({ mutual: ["a", "b"], requested: ["b", "c"], account: "me", mutual_total_shown: 2, requested_total_shown: 2, complete: true, note: "메모" }) + "\x1b[0m",
    "",
  ].join("\n");
  const [mutual, requested, complete, note, unverified] = parseSync(output, "me");
  expect([[...mutual], [...requested], complete, note, unverified]).toEqual([["a", "b"], ["c"], true, "메모", []]);
  const screenshotOnTheSameLine = "![목록](/tmp/s/.internal/list.jpg)";
  expect([...parseSync(screenshotOnTheSameLine + line({ mutual: ["a"], requested: [], complete: true }) + "\x1b[0m\n")[0]]).toEqual(["a"]);
  expect(parseSync(line({ mutual: ["a"], requested: [], complete: "true" }))[2]).toBe(false);
  expect(parseSync(line({ mutual: [], requested: [], complete: true, note: null }))[3]).toBe("None");
  expect(parseSync(line({ mutual: [], requested: [], complete: true, note: "가".repeat(300) }))[3]).toBe("가".repeat(200));
  for (const [text, error] of [
    ["완료했습니다", "IndexError: list index out of range"],
    [line({ mutual: ["bad id"], requested: [] }), "ValueError: bad mutual"],
    [line({ mutual: [], requested: "c" }), "ValueError: bad requested"],
  ]) {
    let message = "";
    try {
      parseSync(text);
    } catch (failure) {
      message = `${(failure as Error).name}: ${(failure as Error).message}`;
    }
    expect(message).toBe(error);
  }
});

test("complete needs Aside's flag, the logged-in account and both totals shown", () => {
  const full = { mutual: ["a"], requested: ["b", "c"], account: "me", mutual_total_shown: 1, requested_total_shown: 2, complete: true };
  expect(parseSync(line(full), "me").slice(2, 5)).toEqual([true, "", []]);
  const cases: [Record<string, unknown>, string | undefined, string[]][] = [
    [{ ...full, complete: false }, "me", ["complete"]],
    [{ ...full, account: "someone_else" }, "me", ["account"]],
    [{ ...full, account: undefined }, "me", ["account"]],
    [full, undefined, ["account"]],
    [{ ...full, mutual_total_shown: null }, "me", ["mutual_total"]],
    [{ ...full, mutual_total_shown: 3 }, "me", ["mutual_total"]],
    [{ ...full, mutual_total_shown: true }, "me", ["mutual_total"]],
    [{ ...full, requested_total_shown: undefined }, "me", ["requested_total"]],
    [{ ...full, requested_total_shown: 1 }, "me", ["requested_total"]],
  ];
  for (const [data, account, unverified] of cases) expect(parseSync(line(data), account).slice(2, 5)).toEqual([false, "", unverified]);
  const shownTotalIncludesMutualId = { ...full, requested: ["a", "b"], requested_total_shown: 2 };
  expect(parseSync(line(shownTotalIncludesMutualId), "me")[2]).toBe(true);
});

test("checks tell a value Aside did not give from a different one, without the account id", () => {
  const full = { mutual: ["a"], requested: ["a", "b"], account: "me", mutual_total_shown: 1, requested_total_shown: 2, complete: true };
  const checks = (data: Record<string, unknown>) => parseSync(line(data), "me")[5];
  expect(checks(full)).toEqual({ account: "ok", mutual_total_shown: 1, mutual_read: 1, requested_total_shown: 2, requested_read: 2, requested_total: 2, requested_total_source: "shown" });
  expect(checks({ ...full, account: null, requested_total_shown: null })).toEqual({ account: "missing", mutual_total_shown: 1, mutual_read: 1, requested_total_shown: null, requested_read: 2, requested_total: null, requested_total_source: null });
  expect(checks({ ...full, account: undefined, requested_total_shown: undefined }).account).toBe("missing");
  const other = checks({ ...full, account: "someone_else", requested_total_shown: 5 });
  expect(other).toEqual({ account: "mismatch", mutual_total_shown: 1, mutual_read: 1, requested_total_shown: 5, requested_read: 2, requested_total: 5, requested_total_source: "shown" });
  expect(JSON.stringify(other)).not.toContain("someone_else");
});

test("with no total shown, a requested list read to its confirmed last page is counted, and checks name the source", () => {
  const full = { mutual: ["a"], requested: ["a", "b"], account: "me", mutual_total_shown: 1, requested_total_shown: null, complete: true };
  const read = (data: Record<string, unknown>) => parseSync(line(data), "me");
  const lastPageConfirmed = { ...full, requested_list_end: true };
  const end = read(lastPageConfirmed);
  expect(end.slice(2, 5)).toEqual([true, "", []]);
  expect(end[5]).toEqual({ account: "ok", mutual_total_shown: 1, mutual_read: 1, requested_total_shown: null, requested_read: 2, requested_total: 2, requested_total_source: "list_end" });
  const notLiterallyTrue = [false, "true", 1, null, undefined];
  for (const listEnd of notLiterallyTrue) {
    const [, , complete, , unverified, checks] = read({ ...full, requested_list_end: listEnd });
    expect([complete, unverified, checks.requested_total, checks.requested_total_source]).toEqual([false, ["requested_total"], null, null]);
  }
  const shorterThanShownTotal = read({ ...lastPageConfirmed, requested_total_shown: 5 });
  expect([shorterThanShownTotal[2], shorterThanShownTotal[4], shorterThanShownTotal[5].requested_total, shorterThanShownTotal[5].requested_total_source]).toEqual([false, ["requested_total"], 5, "shown"]);
  const unverifiedDespiteLastPage = (missing: Record<string, unknown>) => read({ ...lastPageConfirmed, ...missing }).slice(4, 5);
  expect(unverifiedDespiteLastPage({ account: null })).toEqual([["account"]]);
  expect(unverifiedDespiteLastPage({ mutual_total_shown: null })).toEqual([["mutual_total"]]);
});

test("the task reads the logged-in account from the my-blog redirect and asks whether the sent list ended", () => {
  const task = neighborTask("example_owner");
  expect(task).toContain("0) 먼저 https://blog.naver.com/MyBlog.naver 를 연다.");
  expect(task).toContain("account는 0)에서 확인한");
  expect(task).toContain('"requested_list_end":true/false');
  expect(task).toContain("아무것도 누르지 않고 신청·취소·삭제·수락하지 않는다.");
});

test("--only changes no other blog; a row updated after the read started is not lowered", () => {
  const updatedAt = "2026-12-01T00:10:00Z";
  db.run("UPDATE blogs SET updated_at = ? WHERE blog_id = 'c_req'", updatedAt);
  const only = new Set(["b_req", "c_req"]);
  expect(plan(db, new Set(["b_req", "x_new"]), new Set(["y_new"]), true, { only })).toEqual(new Map([["b_req", "mutual"], ["c_req", "none"]]));
  expect(plan(db, new Set(), new Set(), true, { only: new Set(["c_req"]), since: updatedAt })).toEqual(new Map());
  const lastWrite = Math.max(...db.all<{ updated_at: string }>("SELECT updated_at FROM blogs").map((row) => Date.parse(row.updated_at)));
  const readStartedAfterEveryWrite = isoSeconds(lastWrite + 1000);
  expect(plan(db, new Set(), new Set(), true, { since: readStartedAfterEveryWrite })).toEqual(new Map([["a_mutual", "none"], ["b_req", "none"], ["c_req", "none"]]));
});

test("a daily --only read lowers a target missing from both complete lists and touches nothing else", async () => {
  const file = saved(line({ mutual: ["a_mutual", "b_req"], requested: ["z_other"], account: "example_owner", mutual_total_shown: 2, requested_total_shown: 1, complete: true, note: "" }));
  const result = await neighborSyncMain({ dryRun: false, fromFile: file, only: ["b_req", "c_req"] }, deps(), () => {});
  expect(result).toBe(0);
  expect(statuses()).toEqual({ a_mutual: "mutual", b_req: "mutual", c_req: "none", d_none: "none" });
  let out = "";
  expect(await neighborSyncMain({ dryRun: true, fromFile: file, only: ["bad id"] }, deps(), (text) => (out += text))).toBe(1);
  expect(JSON.parse(out)).toEqual({ ok: false, error: "ValueError: bad --only" });
});

test("the read waits for an outreach run holding the Aside profile, then gives up without calling Aside", async () => {
  let clock = Date.parse("2026-12-01T00:00:00Z");
  const timed = (): w.Deps => ({ ...deps(), now: () => clock, sleep: async (ms) => void (clock += ms) });
  const held = tryAsideLock(timed(), "outreach");
  if (!("release" in held)) throw new Error("lock");
  let out = "";
  expect(await neighborSyncMain({ dryRun: false }, timed(), (text) => (out += text))).toBe(1);
  expect(JSON.parse(out)).toEqual({ ok: false, error: "ValueError: Aside 프로필 사용 중(outreach)" });
  expect(clock >= Date.parse("2026-12-01T00:00:00Z") + LOCK_WAIT_MS).toBe(true);
  expect(calls).toEqual([]);
  held.release();
  answerOnceQueueIsEmpty = { code: 0, stdout: new TextEncoder().encode(line({ mutual: [], requested: [], complete: false })), stderr: new Uint8Array() };
  expect(await neighborSyncMain({ dryRun: true }, timed(), () => {})).toBe(0);
  expect(calls.length).toBe(1);
  expect(existsSync(lockFile(timed()))).toBe(false);
});

test("--lock-wait-min sets the wait: 0 gives up at once, a negative value is refused", async () => {
  let clock = Date.parse("2026-12-01T00:00:00Z");
  const start = clock;
  const timed = (): w.Deps => ({ ...deps(), now: () => clock, sleep: async (ms) => void (clock += ms) });
  const held = tryAsideLock(timed(), "outreach");
  if (!("release" in held)) throw new Error("lock");
  const outs: unknown[] = [];
  expect(await neighborSyncMain({ dryRun: false, lockWaitMin: 0 }, timed(), (text) => void outs.push(JSON.parse(text)))).toBe(1);
  expect(clock).toBe(start);
  expect(await neighborSyncMain({ dryRun: false, lockWaitMin: 5 }, timed(), (text) => void outs.push(JSON.parse(text)))).toBe(1);
  expect(clock - start >= 5 * 60_000 && clock - start < LOCK_WAIT_MS).toBe(true);
  expect(await neighborSyncMain({ dryRun: false, lockWaitMin: -1 }, timed(), (text) => void outs.push(JSON.parse(text)))).toBe(1);
  expect(outs).toEqual([
    { ok: false, error: "ValueError: Aside 프로필 사용 중(outreach)" },
    { ok: false, error: "ValueError: Aside 프로필 사용 중(outreach)" },
    { ok: false, error: "ValueError: bad --lock-wait-min" },
  ]);
  expect(calls).toEqual([]);
  held.release();
});

test("outreach leaves its slot unused while neighbor-sync holds the profile; a dead holder's lock is taken over", async () => {
  const held = tryAsideLock(deps(), "neighbor-sync");
  if (!("release" in held)) throw new Error("lock");
  let clock = Date.now();
  const timed: w.Deps = { ...deps(), now: () => clock, sleep: async (ms) => void (clock += ms) };
  expect(await w.decide(timed, db, path.join(root, "blog-comments.json"), Date.parse("2026-12-01T00:00:00Z"), [])).toBe("Aside 프로필 사용 중(neighbor-sync)으로 이번 회차 건너뜀");
  expect(db.get<{ n: number }>("SELECT count(*) AS n FROM actions")!.n).toBe(0);
  held.release();
  writeFileSync(lockFile(deps()), JSON.stringify({ owner: "neighbor-sync", pid: 2 ** 22 + 12345, at: new Date().toISOString() }));
  const taken = tryAsideLock(deps(), "outreach");
  expect("release" in taken).toBe(true);
  if ("release" in taken) taken.release();
  expect(existsSync(lockFile(deps()))).toBe(false);
});

test("the profile stays taken while an Aside child outlives its killed caller", async () => {
  const script = path.join(root, "caller.ts");
  writeFileSync(script, `
    import { tryAsideLock } from ${JSON.stringify(path.join(import.meta.dir, "aside-lock.ts"))};
    import { runProcess } from ${JSON.stringify(path.join(import.meta.dir, "workflow.ts"))};
    tryAsideLock({ dbFile: ${JSON.stringify(deps().dbFile)}, now: Date.now, sleep: async () => {} }, "caller");
    console.log("ready");
    await runProcess(["sleep", "2.5"], { input: "", timeoutMs: 9000 });`);
  const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const caller = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((done) => caller.stdout.once("data", done));
  await pause(300);
  const ended = new Promise((done) => caller.once("exit", done));
  caller.kill("SIGKILL");
  await ended;
  expect("release" in tryAsideLock(deps(), "other")).toBe(false);
  await pause(2500);
  const later = tryAsideLock(deps(), "other");
  expect("release" in later).toBe(true);
  if ("release" in later) later.release();
});

test("a complete read from a file updates statuses, and lowers those no longer listed", async () => {
  const file = saved("Aside 결과\n" + line({ mutual: ["a_mutual", "b_req"], requested: ["e_new"], account: "example_owner", mutual_total_shown: 2, requested_total_shown: 1, complete: true, note: "끝까지 읽음" }));
  expect(plan(db, new Set(["a_mutual", "b_req"]), new Set(["e_new"]), true)).toEqual(new Map([["b_req", "mutual"], ["e_new", "requested"], ["c_req", "none"]]));
  const result = await sync({ fromFile: file });
  expect(result).toEqual({
    code: 0,
    out: { ok: true, dry_run: false, complete: true, seen: { mutual: 2, requested: 1 }, changes: { mutual: 1, requested: 1, none: 1 }, to_none: ["c_req"], to_requested: ["e_new"], note: "끝까지 읽음", unverified: [], to_mutual: ["b_req"], checks: { account: "ok", mutual_total_shown: 2, mutual_read: 2, requested_total_shown: 1, requested_read: 1, requested_total: 1, requested_total_source: "shown" } },
  });
  expect(statuses()).toEqual({ a_mutual: "mutual", b_req: "mutual", c_req: "none", d_none: "none", e_new: "requested" });
  expect(calls).toEqual([]);
});

test("a file read with the account and a sent list read to its end, but no total shown, lowers and records list_end", async () => {
  const file = saved(line({ mutual: ["a_mutual", "b_req"], requested: ["e_new"], account: "example_owner", mutual_total_shown: 2, requested_total_shown: null, requested_list_end: true, complete: true, note: "끝까지 읽음" }));
  const result = await sync({ fromFile: file });
  expect([result.code, result.out.complete, result.out.unverified, result.out.to_none]).toEqual([0, true, [], ["c_req"]]);
  expect(result.out.checks).toEqual({ account: "ok", mutual_total_shown: 2, mutual_read: 2, requested_total_shown: null, requested_read: 1, requested_total: 1, requested_total_source: "list_end" });
  expect(statuses()).toEqual({ a_mutual: "mutual", b_req: "mutual", c_req: "none", d_none: "none", e_new: "requested" });
  expect(calls).toEqual([]);
});

test("an incomplete read only raises; a dry run stores nothing", async () => {
  const file = saved(line({ mutual: ["b_req"], requested: [], complete: false, note: "2페이지에서 멈춤" }));
  const dry = await sync({ fromFile: file, dryRun: true });
  expect(dry.out).toEqual({ ok: true, dry_run: true, complete: false, seen: { mutual: 1, requested: 0 }, changes: { mutual: 1, requested: 0, none: 0 }, to_none: [], to_requested: [], note: "2페이지에서 멈춤", unverified: ["complete", "account", "mutual_total", "requested_total"], to_mutual: ["b_req"], checks: { account: "missing", mutual_total_shown: null, mutual_read: 1, requested_total_shown: null, requested_read: 0, requested_total: null, requested_total_source: null } });
  expect(statuses().b_req).toBe("requested");
  await sync({ fromFile: file });
  expect(statuses()).toEqual({ a_mutual: "mutual", b_req: "mutual", c_req: "requested", d_none: "none" });
});

test("Aside reads the lists with the configured account, and its failures are reported", async () => {
  answerOnceQueueIsEmpty = { code: 0, stdout: new TextEncoder().encode(line({ mutual: ["a_mutual"], requested: ["b_req", "c_req"], complete: true })), stderr: new Uint8Array() };
  expect((await sync({})).out.changes).toEqual({ mutual: 0, requested: 0, none: 0 });
  expect(calls).toEqual([["/fake/aside", "--permission", "full-access", "exec", "--profile", "profile", "-m", "test-model", neighborTask("example_owner")]]);
  expect(calls[0].includes("--account")).toBe(false);
  expect(neighborTask("example_owner")).toStartWith("읽기 전용. example_owner로 로그인된 네이버 블로그의 내 블로그 바로가기와 이웃관리");
  answerOnceQueueIsEmpty = { code: 2, stdout: new Uint8Array(), stderr: new Uint8Array() };
  expect(await sync({})).toEqual({ code: 1, out: { ok: false, error: "ValueError: Aside 실행 실패" } });
  const missing = await sync({}, { asideProfile: undefined, file: "/cfg.json" });
  expect(missing).toEqual({ code: 1, out: { ok: false, error: "ValueError: 설정 누락: asideProfile (/cfg.json)" } });
  const gone = await sync({ fromFile: path.join(root, "nope.txt") });
  expect(gone).toEqual({ code: 1, out: { ok: false, error: `FileNotFoundError: [Errno 2] No such file or directory: '${path.join(root, "nope.txt")}'` } });
});

test("a 402 on the read-only Aside call is retried once with the fallback model", async () => {
  queuedAnswers = [
    { code: 1, stdout: new Uint8Array(), stderr: new TextEncoder().encode("Error: 402 Payment Required") },
    { code: 0, stdout: new TextEncoder().encode(line({ mutual: ["a_mutual"], requested: [], complete: false, note: "" })), stderr: new Uint8Array() },
  ];
  expect((await sync({})).code).toBe(0);
  expect(calls.map((argv) => argv[argv.indexOf("-m") + 1])).toEqual(["test-model", "fallback-model"]);
  expect(calls.every((argv) => argv.slice(0, 5).join(" ") === "/fake/aside --permission full-access exec --profile")).toBe(true);
  expect(calls.every((argv) => argv.includes("--account"))).toBe(false);
});

test("a real child process: the read-only sync falls back once on a 402, with no --account", async () => {
  const fake = path.join(root, "fake-aside");
  const argvFile = path.join(root, "argv");
  const answerLine = line({ mutual: ["a_mutual"], requested: [], complete: false, note: "" }).split("\n").at(-1)!;
  writeFileSync(path.join(root, "answer"), answerLine + "\n");
  writeFileSync(fake, `#!/bin/sh\necho "$1 $2 $3 $4 $5 $6 $7" >> '${argvFile}'\nif [ "$7" = test-model ]; then echo 'Error: 402 Payment Required' >&2; exit 1; fi\ncat '${path.join(root, "answer")}'\n`, { mode: 0o755 });
  const exec: w.Deps["exec"] = async (argv) => {
    const run = spawnSync(argv[0], argv.slice(1));
    return { code: run.status ?? 1, stdout: run.stdout, stderr: run.stderr };
  };
  let out = "";
  const code = await neighborSyncMain({ dryRun: true }, { ...deps({ asideCli: fake }), exec }, (text) => (out += text));
  expect([code, JSON.parse(out).ok]).toEqual([0, true]);
  expect(readFileSync(argvFile, "utf8")).toBe(
    "--permission full-access exec --profile profile -m test-model\n--permission full-access exec --profile profile -m fallback-model\n",
  );
});

test("the CLI takes neighbor_sync.py's options and prints its JSON line", () => {
  const file = saved(line({ mutual: ["z_new"], requested: [], complete: false, note: "" }));
  const run = (...args: string[]) => spawnSync(process.execPath, [path.join(here, "cli.ts"), "--db", dbFile, "neighbor-sync", ...args], { encoding: "utf8", env: { ...process.env, REELS_USER_DATA: root } });
  const dry = run("--dry", "--from-file", file);
  expect([dry.status, dry.stdout, dry.stderr]).toEqual([0, '{"ok": true, "dry_run": true, "complete": false, "seen": {"mutual": 1, "requested": 0}, "changes": {"mutual": 1, "requested": 0, "none": 0}, "to_none": [], "to_requested": [], "note": "", "unverified": ["complete", "account", "mutual_total", "requested_total"], "to_mutual": ["z_new"], "checks": {"account": "missing", "mutual_total_shown": null, "mutual_read": 1, "requested_total_shown": null, "requested_read": 0, "requested_total": null, "requested_total_source": null}}\n', ""]);
  const wrong = run("--from-file");
  expect([wrong.status, wrong.stderr.split("\n")[1]]).toEqual([2, "blog-outreach: error: argument --from-file: expected one argument"]);
  const lockWaitUnusedWithFile = ["--lock-wait-min", "0"];
  expect(run(...lockWaitUnusedWithFile, "--dry-run", "--from-file", file).status).toBe(0);
  const notInt = run("--lock-wait-min", "x", "--from-file", file);
  expect([notInt.status, notInt.stderr.split("\n")[1]]).toEqual([2, "blog-outreach: error: argument --lock-wait-min: invalid int value: 'x'"]);
});
