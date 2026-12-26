import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "./bun-sqlite";
import { type Db, clock, isoSeconds as iso } from "./db";
import { Preview, unescape } from "./html-preview";
import * as outreach from "./outreach";
import * as w from "./workflow";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const nov28Kst = (hour: number, minute = 0) => Date.UTC(2026, 10, 28, hour - 9, minute);
const SLOT = nov28Kst(14);
const URL = "https://m.blog.naver.com/example/42";
const OTHER = "https://m.blog.naver.com/second/52";
const ROOM = "room-1";
const OWNER_BLOG_ID = "example_owner";
const here = import.meta.dir;

const row = (url = URL, key = "1"): w.Message => ({ message_text: "private body " + url, message_id: key, source_room: ROOM, sent_at: iso(SLOT) });
const response = (changes: Record<string, unknown> = {}) =>
  JSON.stringify({
    url: URL, like: "done", reply: "done", request: "done",
    like_was_on_initially: false, like_clicked: true, like_visible_after_reload: true,
    reply_visible_after_reload: true, [`reply_author_is_${OWNER_BLOG_ID}`]: true, reply_exact_text: true, reply_timestamp_visible: true,
    comment: "실제 확인한 예시", neighbor: "requested", note: "확인", ...changes,
  });
const page = (title: string, description = "", width = 0, height = 0) =>
  `<meta property="og:title" content="${title}"><meta property="og:description" content="${description}">` +
  (width ? `<script data-module='{"type":"v2_video","data":{"originalWidth":${width},"originalHeight":${height}}}'></script>` : "");
const bytes = (text: string) => new TextEncoder().encode(text);
const done = (stdout: string, code = 0, stderr = ""): w.ExecResult => ({ code, stdout: bytes(stdout), stderr: bytes(stderr) });
const quietRoom = (argv: string[]) => {
  const messageBeforeWindow = { log_id: w.logIdAt(SLOT - 6 * HOUR), sent_at: (SLOT - 6 * HOUR) / 1000, message: "" };
  const probesForOneEarlierMessage = argv.at(-2) === "1";
  return done(probesForOneEarlierMessage ? JSON.stringify([messageBeforeWindow]) : "[]");
};
const refuseUnfakedCommand = () => {
  throw new Error("live command");
};
const refuseUnfakedHttp = () => {
  throw new Error("live HTTP");
};

let root: string;
let dbFile: string;
let comments: string;
let db: Db;
const opened: Db[] = [];
let calls: { argv: string[]; input?: string }[];
let execute: (argv: string[], input?: string) => w.ExecResult | Promise<w.ExecResult>;
let pages: string[];
let fetchPage: (url: string) => { status: number; body: Uint8Array } | Promise<{ status: number; body: Uint8Array }>;
const realNow = clock.now;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "outreach-workflow-"));
  dbFile = path.join(root, "db");
  comments = path.join(root, "blog-comments.json");
  clock.now = () => SLOT + 5 * MINUTE;
  db = open(dbFile);
  calls = [];
  pages = [];
  execute = refuseUnfakedCommand;
  fetchPage = refuseUnfakedHttp;
});
afterEach(() => {
  clock.now = realNow;
  for (const each of opened.splice(0)) each.close();
  rmSync(root, { recursive: true, force: true });
});

function open(file: string) {
  const handle = openDb(file);
  opened.push(handle);
  return handle;
}

function deps(overrides: Partial<w.Deps> = {}): w.Deps {
  return {
    env: {},
    dbFile,
    commentsFile: comments,
    open,
    config: { file: path.join(root, "workflow-config.json"), kakaoCli: "/fake/kakao", asideCli: "/fake/aside", kakaoRoom: ROOM, naverBlogId: OWNER_BLOG_ID, asideProfile: "profile", asideModelFile: "/fake/model.json", model: "test-model", fallbackModel: "fallback-model" },
    now: () => clock.now(),
    sleep: async () => {},
    exec: async (argv, options) => {
      calls.push({ argv, input: options.input });
      return execute(argv, options.input);
    },
    httpGet: async (url) => {
      pages.push(url);
      return fetchPage(url);
    },
    tokenHex: () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join(""),
    reels: ["/fake/reels"],
    ...overrides,
  };
}

function seed(url = URL, key = "1") {
  outreach.ingest(db, [row(url, key)]);
  outreach.score(db, [{ post_url: url, food_score: 4, reels_score: 4, total_score: 8 }]);
}

function addMutualNeighbors(count: number) {
  for (let index = 0; index < count; index++) outreach.setNeighbor(db, `m${index}`, "mutual");
}

async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a failure");
}

test("outside slot and dry run have no access (test_outside_slot_and_dry_no_access)", async () => {
  const blocked = deps({ open: () => { throw new Error("DB write"); }, exec: async () => { throw new Error("live command"); } });
  const notSlots = ["dry-run", "", "2026-11-28T14:00:00"];
  const expiredSlot = iso(SLOT - 2 * HOUR);
  const futureSlot = iso(SLOT + 10 * MINUTE);
  const futureSlotInUtc = "2026-11-28T14:00:00Z";
  for (const value of [...notSlots, futureSlotInUtc, expiredSlot, futureSlot]) expect(await w.run(blocked, value)).toContain("건너뜀");
  expect(await w.run(blocked, "dry-run")).toBe("슬롯 형식이 아니거나 테스트 입력으로 건너뜀");
  expect(await w.run(blocked, futureSlot)).toBe("슬롯 유효 시간(2시간) 밖으로 건너뜀");
  expect(await w.run(blocked, expiredSlot)).toBe("슬롯 유효 시간(2시간) 밖으로 건너뜀");
  expect(w.scheduled(iso(SLOT), SLOT + w.BALLOT_TTL)).toBeNull();
  expect(w.scheduled(iso(SLOT), SLOT + w.BALLOT_TTL - 1)).toBe(SLOT);
  expect(w.scheduled(iso(SLOT), SLOT - 1)).toBeNull();
});

test("collect scope and paging (test_collect_scope_and_paging)", async () => {
  const message = (at: number, text: string, id = w.logIdAt(at)) => ({ log_id: id, sent_at: at / 1000, message: text, author_name: "private" });
  const page = [message(SLOT - 2 * HOUR - 4 * MINUTE, URL), ...Array.from({ length: 100 }, () => message(SLOT, URL)), message(SLOT - HOUR, OTHER), message(SLOT, "just text"), message(SLOT + MINUTE, URL)];
  execute = () => done(JSON.stringify(page));
  const data = await w.collect(deps(), SLOT - 2 * HOUR, SLOT);
  expect(data.length).toBe(101);
  expect(Object.keys(data[0]).sort()).toEqual(["message_id", "message_text", "sent_at", "source_room"]);
  const fiveMinutesBeforeWindow = w.logIdAt(SLOT - 2 * HOUR - 5 * MINUTE);
  const singleReadToNewest = ["/fake/kakao", "message", "list", "--from", fiveMinutesBeforeWindow, "-n", String(w.FETCH_ALL), ROOM];
  expect(calls.map((call) => call.argv)).toEqual([singleReadToNewest]);
});

test("log IDs carry their send time (observed rule)", () => {
  const at = Date.UTC(2026, 11, 5, 14, 23, 4);
  const id = BigInt(w.logIdAt(at));
  expect(Number((id >> 23n) + 1_320_937_200_000n)).toBe(at);
  const largestIdAtTheSameInstant = id + (1n << 23n) - 1n;
  expect(BigInt(w.logIdAt(at + 1000)) > largestIdAtTheSameInstant).toBe(true);
});

test("an empty window is checked against the newest earlier message", async () => {
  const start = SLOT - 2 * HOUR;
  const older = { log_id: w.logIdAt(start - HOUR), sent_at: (start - HOUR) / 1000, message: URL };
  for (const [probe, outcome] of [
    [[older], "ok"],
    [[], "카톡 수집 구간 확인 불가"],
    [[{ ...older, log_id: w.logIdAt(start + MINUTE), sent_at: (start + MINUTE) / 1000 }], "카톡 수집 구간 확인 불가"],
  ] as const) {
    calls.length = 0;
    const answers = ["[]", JSON.stringify(probe)];
    execute = () => done(answers.shift()!);
    if (outcome === "ok") expect(await w.collect(deps(), start, SLOT)).toEqual([]);
    else expect((await failure(w.collect(deps(), start, SLOT))).message).toBe(outcome);
    expect(calls.at(-1)!.argv).toEqual(["/fake/kakao", "message", "list", "--from", w.logIdAt(start - 12 * HOUR), "-n", "1", ROOM]);
  }
});

test("public video metadata (test_public_video_metadata)", () => {
  const preview = new Preview();
  preview.feed(`<meta property="og:title" content="Example">
        <script data-module='{"type":"v2_video","data":{"originalWidth":720,"originalHeight":1280}}'></script>`);
  expect([preview.meta["og:title"], preview.videos, preview.vertical]).toEqual(["Example", 1, 1]);
});

test("excerpt uses article paragraphs (test_excerpt_uses_article_paragraphs)", () => {
  const preview = new Preview();
  preview.feed('<nav>체험단 광고 메뉴</nav><p class="se-text-paragraph">직접 <b>주문</b>한 메뉴가 나왔다.</p>' + '<p class="se-text-paragraph">음료를 제공받았다고 밝혔다.</p>');
  expect(preview.excerpt()).toBe("음료를 제공받았다고 밝혔다. / 직접 주문한 메뉴가 나왔다.");
});

test("terminal reset in Aside output (test_terminal_reset_in_aside_output)", () => {
  expect(w.asideResult("도구 로그\n" + response() + "\x1b[0m\n", URL, OWNER_BLOG_ID)[0]).toBe("success");
});

test("a proof image printed on the same line as the final JSON is not part of the answer", () => {
  const image = "![재열기 후 확인한 댓글](/tmp/session/.internal/comment.jpg)";
  expect(w.asideResult("도구 로그\n" + image + response() + "\x1b[0m\n", URL, OWNER_BLOG_ID)[0]).toBe("success");
  expect(w.asideResult(image + image + " " + response() + "\n", URL, OWNER_BLOG_ID)[0]).toBe("success");
  expect(w.verifyComment(image + JSON.stringify({ found: true, url: URL, author_blog_id: OWNER_BLOG_ID, comment_text: "좋아요!" }) + "\x1b[0m\n", URL, "좋아요!", OWNER_BLOG_ID)).not.toBeNull();
});

test("a sentence printed on the same line as the final JSON does not hide a posted comment", () => {
  const leadsSeenInErrorLog = ["!", "댓글 등록 확인. ", "재열기 후 작성자·전문 확인함."];
  for (const lead of leadsSeenInErrorLog) {
    const [status, states, comment] = w.asideResult("도구 로그\n" + lead + response() + "\x1b[0m\n", URL, OWNER_BLOG_ID);
    expect([lead, status, states, comment]).toEqual([lead, "success", ["done", "done", "done"], "실제 확인한 예시"]);
  }
  const bracesBeforeAndInsideAnswer = "완료 {중간} " + response({ note: "확인 {괄호}" }) + "\n";
  expect(w.asideResult(bracesBeforeAndInsideAnswer, URL, OWNER_BLOG_ID)[0]).toBe("success");
  const answersNotOnTheFinalLine = ["재 " + response() + "\n끝", response() + "\n재열기 후 확인"];
  for (const output of answersNotOnTheFinalLine) expect(() => w.asideResult(output, URL, OWNER_BLOG_ID)).toThrow();
  const withoutUrlProof = JSON.parse(response());
  delete withoutUrlProof.url;
  expect(() => w.asideResult("재열기 후 확인 " + JSON.stringify(withoutUrlProof), URL, OWNER_BLOG_ID)).toThrow();
  expect(() => w.asideResult("재 " + response({ url: OTHER }), URL, OWNER_BLOG_ID)).toThrow();
});

test("a sentence before the final JSON is read through handle and records success", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = (argv) => (argv[0] === "/fake/reels" ? done(JSON.stringify({ ok: true })) : done("도구 로그\n재열기 후 작성자 확인." + response()));
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toContain("공감 완료 · 댓글 완료 · 서이추 완료");
  expect(db.get("SELECT action_result, comment_text FROM actions")).toEqual({ action_result: "success", comment_text: "실제 확인한 예시" });
  expect(existsSync(path.join(root, "workflow-errors.log"))).toBe(false);
});

test("entire flow with isolated commands (test_entire_flow_with_isolated_commands)", async () => {
  fetchPage = () => ({ status: 200, body: bytes(page("공개 제목", "미리보기", 1, 2)) });
  execute = (argv, input) => {
    if (argv[0] === "/fake/kakao") return done(JSON.stringify([{ log_id: w.logIdAt(SLOT), sent_at: SLOT / 1000, message: row().message_text }]));
    if (argv[0] === "/fake/aside") {
      expect(argv.at(-1)).toContain(URL);
      return done(response());
    }
    expect(argv).toEqual(["/fake/reels", "create-blog-comment", "--input", "-"]);
    expect(JSON.parse(input!).postUrl).toBe(URL);
    return done('{"ok":true}');
  };
  const run = deps();
  const ballot = await w.run(run, iso(SLOT));
  expect(ballot).not.toContain("private body");
  const parsed = JSON.parse(ballot);
  expect(parsed.posts).toEqual([[1, "공개 제목", "미리보기", 1, 1]]);
  expect(await w.vote(run, parsed.vote, "54E")).toContain("공감 완료");
  expect(await w.run(run, iso(SLOT))).toContain("이미 처리");
  expect(calls.length).toBe(3);
  expect(db.get("SELECT action_result, comment_text FROM actions")).toEqual({ action_result: "success", comment_text: "실제 확인한 예시" });
});

test("no hour rule or daily share in the CLI, after 3000 mutual neighbors too (was test_cap_includes_failed_makeup_and_same_day)", () => {
  seed();
  seed(OTHER, "2");
  addMutualNeighbors(3000);
  for (let index = 0; index < 5; index++)
    db.run("INSERT INTO actions(action_id,post_url,blog_id,selected_at,action_result,slot) VALUES(?,?,?,?,?,?)", String(index), URL, "example", iso(SLOT - HOUR), "success", iso(SLOT - HOUR - index * MINUTE));
  const oddHourSlot = nov28Kst(13, 20);
  expect(w.slotLimit(db, oddHourSlot)).toBeUndefined();
  expect(w.selectSlot(db, comments, oddHourSlot, [URL, OTHER])[0]?.[1]).toBe(OTHER);
  expect(w.selectSlot(db, comments, oddHourSlot, [URL, OTHER])).toEqual([null, "이미 처리한 회차"]);
});

test("the 100 pending cap holds before and after 3000 mutual neighbors (was test_boost_mode_30min_until_200_mutual_or_20_pending)", () => {
  seed();
  const halfSlot = nov28Kst(9, 30);
  expect(w.scheduled(iso(halfSlot), halfSlot + 5 * MINUTE)).toBe(halfSlot);
  for (let index = 0; index < w.PENDING_CAP; index++) outreach.setNeighbor(db, `req${index}`, "requested");
  expect(w.selectSlot(db, comments, halfSlot, [URL])[1]).toContain("신청 대기 100명");
  addMutualNeighbors(3000);
  expect(w.slotLimit(db, halfSlot)).toBe("서이추 신청 대기 100명(100명 이상)으로 대기 중 (현재 서로이웃 3000명)");
  outreach.setNeighbor(db, "req0", "none");
  expect(w.selectSlot(db, comments, halfSlot, [URL])[0]).not.toBeNull();
});

test("stale requests are blacklisted before the 100-person pending cap is checked", () => {
  try {
    seed();
    clock.now = () => Date.parse("2026-11-01T00:00:00Z");
    for (let index = 0; index < w.PENDING_CAP; index++) outreach.setNeighbor(db, `stale${index}`, "requested");
    clock.now = () => Date.parse("2026-11-08T00:00:00Z");

    const [selected] = w.selectSlot(db, comments, SLOT, [URL]);
    expect(selected?.[1]).toBe(URL);
    expect(w.neighborCounts(db)).toEqual([0, 0]);
    expect(db.get<{ n: number }>("SELECT count(*) AS n FROM analytics_blacklist")!.n).toBe(w.PENDING_CAP);
  } finally {
    clock.now = () => Date.now();
  }
});

test("duplicate starts reserve once (test_duplicate_starts_reserve_once)", async () => {
  seed();
  seed(OTHER, "2");
  const script = path.join(root, "pick.ts");
  writeFileSync(
    script,
    `import { openDb } from ${JSON.stringify(path.join(here, "bun-sqlite.ts"))};
import { clock } from ${JSON.stringify(path.join(here, "db.ts"))};
import { selectSlot } from ${JSON.stringify(path.join(here, "workflow.ts"))};
clock.now = () => ${SLOT + 5 * MINUTE};
const db = openDb(${JSON.stringify(dbFile)});
while (Date.now() < Number(process.env.AT)) {}
const [picked] = selectSlot(db, ${JSON.stringify(comments)}, ${SLOT}, ${JSON.stringify([URL, OTHER])});
db.close();
process.stdout.write(picked ? "picked" : "none");
`,
  );
  const at = String(Date.now() + 1500);
  const pick = () =>
    new Promise<string>((resolve) => {
      const child = spawn(process.execPath, [script], { env: { ...process.env, AT: at } });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.stderr.on("data", (chunk) => (out += chunk));
      child.on("close", () => resolve(out));
    });
  const picks = await Promise.all([pick(), pick()]);
  expect(picks.sort()).toEqual(["none", "picked"]);
});

test("out of window and dashboard exclusions (test_out_of_window_and_dashboard_exclusions)", async () => {
  seed(OTHER);
  seed(URL, "2");
  writeFileSync(comments, JSON.stringify({ comments: [{ blogId: "example", status: "posted" }] }));
  expect(await w.prepare(deps(), db, comments, SLOT, [row(URL, "9")])).toContain("후보 없음");
  expect(pages).toEqual([]);
});

test("hold does not visit and incomplete grades are rejected (test_hold_does_not_visit_and_incomplete_grades_rejected)", async () => {
  fetchPage = () => ({ status: 200, body: bytes(page("글")) });
  const run = deps();
  const result = JSON.parse(await w.prepare(run, db, comments, SLOT, [row()]));
  expect(result.posts).toEqual([[1, "글", "", 0, 0]]);
  expect(await failure(w.vote(run, result.vote, "5"))).toBeInstanceOf(w.Stop);
  expect(await w.vote(run, result.vote, "00E")).toContain("후보 없음");
  expect(db.get("SELECT status FROM scores WHERE post_url=?", URL)).toEqual({ status: "hold" });
  expect(calls).toEqual([]);
});

test("invalid Aside output stays unknown (test_invalid_aside_output_stays_unknown)", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = () => done(response() + "\n미확인");
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toContain("확인 필요");
  expect(db.get("SELECT action_result, comment_text FROM actions")).toEqual({ action_result: "unknown", comment_text: null });
  expect(calls.length).toBe(1);
});

test("reply needs reload, author and exact text (test_reply_needs_reload_author_and_exact_text)", () => {
  for (const name of ["reply_visible_after_reload", `reply_author_is_${OWNER_BLOG_ID}`, "reply_exact_text"])
    for (const value of [undefined, false, "true"]) {
      const report = JSON.parse(response());
      if (value === undefined) delete report[name];
      else report[name] = value;
      const [status, states, comment] = w.asideResult(JSON.stringify(report), URL, OWNER_BLOG_ID);
      expect([name, value, status, states, comment]).toEqual([name, value, "partial", ["done", "unknown", "done"], ""]);
    }
});

test("reply timestamp is optional (test_reply_timestamp_is_optional)", () => {
  const report = JSON.parse(response());
  delete report.reply_timestamp_visible;
  const [status, states, comment] = w.asideResult(JSON.stringify(report), URL, OWNER_BLOG_ID);
  expect([status, states, comment]).toEqual(["success", ["done", "done", "done"], report.comment]);
});

test("existing neighbors are not selected (test_existing_neighbors_not_selected)", () => {
  seed();
  seed(OTHER, "2");
  outreach.setNeighbor(db, "example", "mutual");
  outreach.setNeighbor(db, "second", "requested");
  expect(w.selectSlot(db, comments, SLOT, [URL, OTHER])[0]).toBeNull();
  expect(db.get("SELECT count(*) AS n FROM actions")).toEqual({ n: 0 });
});

test("partial and inconsistent Aside result (test_partial_and_inconsistent_aside_result)", () => {
  expect(w.asideResult(response({ request: "unknown", neighbor: "unknown" }), URL, OWNER_BLOG_ID)[0]).toBe("partial");
  expect(() => w.asideResult(response({ reply: "none" }), URL, OWNER_BLOG_ID)).toThrow();
  expect(() => w.asideResult(response({ url: OTHER }), URL, OWNER_BLOG_ID)).toThrow();
});

test("ISO Z timestamps parse cleanly (test_iso_z_timestamps_parse_cleanly)", () => {
  expect(outreach.timestamp("2026-11-29T03:00:08Z")).toBe("2026-11-29T03:00:08Z");
  expect(outreach.timestamp("2026-11-29T03:00:08z")).toBe("2026-11-29T03:00:08Z");
  expect(w.parseIso(iso(SLOT))).toBe(SLOT);
});

test("an unconfirmed reply is rechecked read-only and a failed Dashboard record is reported", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = (argv) => {
    if (argv[0] === "/fake/reels") return done("not json", 0);
    if (argv.at(-1)!.startsWith("읽기 전용 검증"))
      return done(JSON.stringify({ url: URL, found: true, author_blog_id: OWNER_BLOG_ID, comment_text: "맛있어 보여요", display_time: "방금", comment_id: 7 }));
    return done("progress\n" + response({ reply_exact_text: false, attempt_comment: "맛있어 보여요", comment: "", note: "토스트만 봄" }));
  };
  const report = await w.handle(deps(), db, selected![0], selected![1], reason);
  expect(calls.map((call) => call.argv[0])).toEqual(["/fake/aside", "/fake/aside", "/fake/reels", "/fake/reels"]);
  const [writeCall, recheckCall, , lookupAfterFailedCreate] = calls;
  expect(lookupAfterFailedCreate.argv).toEqual(["/fake/reels", "list-blog-comments", "--post-url", URL]);
  expect(recheckCall.argv.at(-1)).toEndWith(`검사할 데이터: {"url": "${URL}", "comment": "맛있어 보여요"}`);
  expect(writeCall.argv).toEqual(["/fake/aside", "--permission", "full-access", "exec", "--profile", "profile", "-m", "test-model", writeCall.argv.at(-1)!]);
  expect(report).toBe(
    `${URL} (맛집 4점·릴스 4점) · 공감 완료 · 댓글 완료 · 서이추 완료 · 제출 응답 미확인. 재열기에서 작성자·전문 확인 (방금, ID 7). 시도 문구: 맛있어 보여요 · 시도 ${iso(SLOT + 5 * MINUTE)} · Dashboard 기록 확인 필요`,
  );
  expect(db.get("SELECT action_result, comment_text FROM actions")).toEqual({ action_result: "success", comment_text: "맛있어 보여요" });
});

test("a comment Aside already recorded as posted is not reported as a missing Dashboard record", async () => {
  const refusedAsAlreadyRecorded = done(JSON.stringify({ ok: false, error: { code: "DUPLICATE" } }), 1);
  const listed = (status: string, postUrl = URL) => done(JSON.stringify({ ok: true, tool: "reels_list_blog_comments", data: { total: 1, comments: [{ postUrl, status }] } }));
  const cases: [w.ExecResult, string][] = [
    [listed("posted"), ""],
    [listed("reciprocated"), ""],
    [listed("draft"), " · Dashboard 기록 확인 필요"],
    [listed("posted", OTHER), " · Dashboard 기록 확인 필요"],
    [done(JSON.stringify({ ok: true, data: { total: 0, comments: [] } })), " · Dashboard 기록 확인 필요"],
    [done("", 1), " · Dashboard 기록 확인 필요"],
  ];
  const startWithNoExcludedBlogs = (name: string) => {
    dbFile = path.join(root, name);
    db = open(dbFile);
    seed();
  };
  for (const [index, [lookup, flag]] of cases.entries()) {
    startWithNoExcludedBlogs(`db-${index}`);
    const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
    calls = [];
    execute = (argv) => (argv[0] !== "/fake/reels" ? done(response()) : argv[1] === "create-blog-comment" ? refusedAsAlreadyRecorded : lookup);
    const report = await w.handle(deps(), db, selected![0], selected![1], reason);
    expect(report.endsWith(`시도 ${iso(SLOT + 5 * MINUTE)}${flag}`)).toBe(true);
    expect(calls.map((call) => call.argv[1])).toEqual([calls[0].argv[1], "create-blog-comment", "list-blog-comments"]);
  }
  startWithNoExcludedBlogs("db-created");
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  calls = [];
  execute = (argv) => (argv[0] === "/fake/reels" ? done(JSON.stringify({ ok: true })) : done(response()));
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).not.toContain("Dashboard 기록 확인 필요");
  const asideAndCreateWithoutLookup = 2;
  expect(calls.length).toBe(asideAndCreateWithoutLookup);
});

test("a post Aside leaves alone is filtered and the next candidate is tried", async () => {
  seed();
  seed(OTHER, "2");
  outreach.score(db, [{ post_url: OTHER, food_score: 1, reels_score: 1, total_score: 2 }]);
  execute = (argv) =>
    done(
      argv.at(-1)!.includes(URL)
        ? response({ like: "none", reply: "none", request: "none", comment: "", neighbor: "mutual", note: "이미 이웃" })
        : response({ url: OTHER, like: "none", reply: "none", request: "none", comment: "", neighbor: "none", note: "협찬" }),
    );
  const report = await w.decide(deps(), db, comments, SLOT, [URL, OTHER]);
  const nothingLeftInThirdRound = "조건에 맞는 새 후보 없음";
  expect(report).toBe(`제외: ${URL} / 제외: ${OTHER} / ${nothingLeftInThirdRound}`);
  expect(db.all("SELECT status, reason FROM scores ORDER BY post_url")).toEqual([
    { status: "filtered", reason: "본문 확인 후 제외(협찬·광고 등)" },
    { status: "filtered", reason: "본문 확인 후 제외(협찬·광고 등)" },
  ]);
  expect(db.get("SELECT neighbor_status FROM blogs WHERE blog_id='example'")).toEqual({ neighbor_status: "mutual" });
  expect(db.all("SELECT action_result FROM actions")).toEqual([{ action_result: "skipped" }, { action_result: "skipped" }]);
});

test("Aside failing to run is an unknown outcome that keeps the blog excluded", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = () => done("", 1);
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toBe(
    `${URL} (맛집 4점·릴스 4점) · 공감 확인 필요 · 댓글 확인 필요 · 서이추 확인 필요 · Aside 최종 결과 확인 불가 · 시도 ${iso(SLOT + 5 * MINUTE)}`,
  );
  expect(w.excludedBlogs(db, comments, SLOT).has("example")).toBe(true);
});

const ASIDE_NEVER_STARTED = "Aside isn't running. Opening Aside...\nAside didn't finish starting within 60s (http://127.0.0.1:21420/health never reported ready). Make sure Aside Browser is open, then retry.\n";

test("Aside that never started is retried once, and a second start failure releases the action with nothing done", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = () => done("", 1, ASIDE_NEVER_STARTED);
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toBe(
    `${URL} (맛집 4점·릴스 4점) · 공감 미실행 · 댓글 미실행 · 서이추 미실행 · Aside 시작 실패(세션 없음, 1회 재시도) · 네이버 동작 없음 · 시도 ${iso(SLOT + 5 * MINUTE)}`,
  );
  expect(calls.length).toBe(2);
  expect(db.get("SELECT action_result FROM actions")).toEqual({ action_result: "failed" });
  const log = readFileSync(path.join(root, "workflow-errors.log"), "utf8");
  expect(log.match(/stage=실행 exit=1/g)?.length).toBe(2);
});

test("Aside that starts on the retry carries on as a normal run", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  let runs = 0;
  execute = (argv) => (argv[0] !== "/fake/aside" ? done(JSON.stringify({ ok: true })) : ++runs === 1 ? done("", 1, ASIDE_NEVER_STARTED) : done(response()));
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toContain("공감 완료 · 댓글 완료 · 서이추 완료");
  expect(runs).toBe(2);
  expect(db.get("SELECT action_result FROM actions")).toEqual({ action_result: "success" });
});

test("a start failure after a session was created, or with other output, is never retried", async () => {
  const cases: [string, string][] = [
    ["", "created new session: abc\n" + ASIDE_NEVER_STARTED],
    ["page text", ASIDE_NEVER_STARTED],
    ["", "Aside isn't running. Opening Aside...\nError: timeout\n"],
  ];
  for (const [stdout, stderr] of cases) expect(w.asideNotStarted(done(stdout, 1, stderr))).toBe(false);
  expect(w.asideNotStarted(done("", 1, ASIDE_NEVER_STARTED))).toBe(true);
  expect(w.asideNotStarted(done("", 0, ASIDE_NEVER_STARTED))).toBe(false);
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = () => done("", 1, "created new session: abc\n" + ASIDE_NEVER_STARTED);
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toContain("Aside 최종 결과 확인 불가");
  expect(calls.length).toBe(1);
  expect(db.get("SELECT action_result FROM actions")).toEqual({ action_result: "unknown" });
});

test("a failed Aside run leaves its stage, exit code and output tail in the log, without the account settings", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  const config = { ...deps().config, asideProfile: "profile-9ab2", naverBlogId: "blog_x9" };
  execute = (argv) => done("", 3, `bad ${argv.join(" ")} ` + "x".repeat(2000) + " END");
  expect(await w.handle(deps({ config }), db, selected![0], selected![1], reason)).toContain("Aside 최종 결과 확인 불가");
  const log = readFileSync(path.join(root, "workflow-errors.log"), "utf8");
  expect(log).toStartWith(`--- ${iso(SLOT + 5 * MINUTE)} aside\n`);
  expect(log).toContain("stage=실행 exit=3 error=ValueError");
  expect(log).toContain("stderr 끝: …");
  expect(log).toContain("END");
  const lengthOnlyACutTailFits = 1000;
  expect(log.length < lengthOnlyACutTailFits).toBe(true);
  for (const secret of ["profile-9ab2", "blog_x9"]) expect(log.includes(secret)).toBe(false);
  const taskPromptPhrase = "한 글만";
  expect(log).not.toContain(taskPromptPhrase);
});

test("an Aside answer that cannot be read is logged as the parse stage", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = () => done("도구 로그\n미확인");
  await w.handle(deps(), db, selected![0], selected![1], reason);
  const log = readFileSync(path.join(root, "workflow-errors.log"), "utf8");
  expect(log).toContain("stage=해석 exit=0 error=JSONDecodeError");
  expect(log).toContain("stdout 끝: 도구 로그\n미확인");
});

test("a 402 never reruns the writing call: an action taken before the output was lost happens once", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  const asideThatSubmitsThenPrintsOnly402 = path.join(root, "fake-aside");
  const actions = path.join(root, "external-actions");
  const argvFile = path.join(root, "argv");
  writeFileSync(asideThatSubmitsThenPrintsOnly402, `#!/bin/sh\necho submitted >> '${actions}'\necho "$1 $2 $3 $4 $5 $6 $7" >> '${argvFile}'\necho 'Error: 402 Payment Required' >&2\nexit 1\n`, { mode: 0o755 });
  const exec: w.Deps["exec"] = async (argv) => {
    const run = spawnSync(argv[0], argv.slice(1));
    return { code: run.status ?? 1, stdout: run.stdout, stderr: run.stderr };
  };
  const report = await w.handle(deps({ config: { ...deps().config, asideCli: asideThatSubmitsThenPrintsOnly402 }, exec }), db, selected![0], selected![1], reason);
  expect(readFileSync(actions, "utf8")).toBe("submitted\n");
  expect(readFileSync(argvFile, "utf8")).toBe("--permission full-access exec --profile profile -m test-model\n");
  expect(report).toContain("Aside 최종 결과 확인 불가");
  expect(db.get("SELECT action_result FROM actions")).toEqual({ action_result: "unknown" });
  expect(w.excludedBlogs(db, comments, SLOT).has("example")).toBe(true);
  expect(readFileSync(path.join(root, "workflow-errors.log"), "utf8")).toContain("402 Payment Required");
});

test("a 402 counts only as the CLI's own error line on stderr with nothing on stdout", () => {
  const credit = (stdout: string, stderr: string, code = 1) => w.creditExhausted(done(stdout, code, stderr));
  expect(credit("", "Error: 402 Payment Required")).toBe(true);
  expect(credit("", "aside: HTTP 402 — insufficient credits")).toBe(true);
  expect(credit("", "402 Payment Required")).toBe(true);
  const pageTextMentioning402 = "방문 후기: 402호\n[402] 예약";
  const pageTextFromOpenedBlog = "방문 후기: 402호";
  const sessionThatMayHaveSubmitted = "created new session: 7\n";
  const pageLineEchoedToStderr = "페이지 문구: 402호";
  expect(credit(pageTextMentioning402, "")).toBe(false);
  expect(credit(pageTextFromOpenedBlog, "Error: 402 Payment Required")).toBe(false);
  expect(credit(sessionThatMayHaveSubmitted, "Error: 402 Payment Required")).toBe(false);
  expect(credit("", pageLineEchoedToStderr)).toBe(false);
  expect(credit("", "Error: 402 Payment Required", 0)).toBe(false);
});

test("page text with 402 and no session line is not a confirmed start failure, so no retry", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = () => done("방문 후기: 402호 예약 글\n모델이 읽은 본문", 1, "");
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toContain("Aside 최종 결과 확인 불가");
  expect(calls.length).toBe(1);
  expect(readFileSync(path.join(root, "workflow-errors.log"), "utf8")).toContain("stage=실행 exit=1");
});

test("a stderr 402 beside page text on stdout is not a confirmed start failure, so no retry", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = () => done("방문 후기: 402호 예약 글", 1, "Error: 402 Payment Required");
  expect(await w.handle(deps(), db, selected![0], selected![1], reason)).toContain("Aside 최종 결과 확인 불가");
  expect(calls.length).toBe(1);
});

test("an exception while rechecking a comment is logged as the check stage, and the posting text is not", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = (argv) => {
    if (argv.at(-1)!.startsWith("읽기 전용 검증")) throw new Error("spawn EAGAIN");
    return done("progress\n" + response({ reply_exact_text: false, attempt_comment: "비밀 댓글 문구", comment: "", note: "토스트만 봄" }));
  };
  const report = await w.handle(deps(), db, selected![0], selected![1], reason);
  const log = readFileSync(path.join(root, "workflow-errors.log"), "utf8");
  expect(log).toContain("stage=확인 exit=- error=Error: spawn EAGAIN");
  expect(log.includes("비밀 댓글 문구")).toBe(false);
  expect(report).toContain("댓글 확인 필요");
  expect(report).toContain("시도 문구: 비밀 댓글 문구");
});

test("every Aside call passes --permission full-access before the subcommand", async () => {
  seed();
  const [selected, reason] = w.selectSlot(db, comments, SLOT, [URL]);
  execute = (argv) => {
    if (argv.at(-1)!.startsWith("읽기 전용 검증"))
      return done(JSON.stringify({ url: URL, found: true, author_blog_id: OWNER_BLOG_ID, comment_text: "맛있어 보여요", display_time: "방금", comment_id: 7 }));
    return done("progress\n" + response({ reply_exact_text: false, attempt_comment: "맛있어 보여요", comment: "" }));
  };
  await w.handle(deps(), db, selected![0], selected![1], reason);
  const aside = calls.filter((call) => call.argv[0] === "/fake/aside");
  expect(aside.length).toBe(2);
  const argvBeforeModel = ["/fake/aside", "--permission", "full-access", "exec", "--profile", "profile", "-m"];
  const modelAndTaskPrompt = 2;
  for (const call of aside) {
    expect(call.argv.slice(0, 7)).toEqual(argvBeforeModel);
    const overridesDefaultAccount = call.argv.includes("--account");
    expect(overridesDefaultAccount).toBe(false);
    expect(call.argv.length).toBe(argvBeforeModel.length + modelAndTaskPrompt);
  }
});

test("ballots: private file, single use, expiry, format errors and stale cleanup", async () => {
  fetchPage = () => ({ status: 200, body: bytes(page("글")) });
  const run = deps();
  const folder = path.join(root, "workflow-pending");
  const stale = path.join(folder, "vote-" + "a".repeat(24) + ".json");
  const result = JSON.parse(await w.prepare(run, db, comments, SLOT, [row()]));
  writeFileSync(stale, "{}");
  utimesSync(stale, new Date(SLOT - 2 * 86_400_000), new Date(SLOT - 2 * 86_400_000));
  const ballot = path.join(folder, `vote-${result.vote}.json`);
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(ballot).mode & 0o777).toBe(0o600);
  expect(readFileSync(ballot, "utf8")).toBe(`{"slot": "${iso(SLOT)}", "urls": ["${URL}"], "pending": ["${URL}"]}`);
  expect((await failure(w.vote(run, "XYZ", "55E"))).message).toBe("평가 번호 오류");
  expect((await failure(w.vote(run, result.vote, "55E 00H"))).message).toBe("평가 누락 또는 형식 오류 (대기 1건, 입력 2건)");
  expect((await failure(w.vote(run, result.vote, "65E"))).message).toBe("평가 누락 또는 형식 오류 (대기 1건, 입력 1건)");
  const ballotKeptForCorrectedVote = existsSync(ballot);
  expect(ballotKeptForCorrectedVote).toBe(true);
  clock.now = () => SLOT + 2 * HOUR;
  expect((await failure(w.vote(run, result.vote, "55E"))).message).toBe("평가 회차 만료");
  clock.now = () => SLOT + 5 * MINUTE;
  const prepareSecondBallot = () => {
    fetchPage = () => ({ status: 200, body: bytes(page("글")) });
    db.run("DELETE FROM scores");
    return w.prepare(run, db, comments, SLOT, [row()]);
  };
  await prepareSecondBallot();
  expect(existsSync(stale)).toBe(false);
  expect(await w.vote(run, result.vote, "00A")).toBe("조건에 맞는 새 후보 없음");
  expect(existsSync(ballot)).toBe(false);
  expect(db.get("SELECT status, is_ad_spam, total_score FROM scores")).toEqual({ status: "filtered", is_ad_spam: 1, total_score: 0 });
  const lines: string[] = [];
  const spentBallotCode = await w.workflowMain("vote", [result.vote, "00A"], run, (text) => lines.push(text));
  expect(spentBallotCode).toBe(1);
  const log = path.join(root, "workflow-errors.log");
  const reportedErrorLength = 120;
  const message = Array.from(`[Errno 2] No such file or directory: '${ballot}'`).slice(0, reportedErrorLength).join("");
  expect(lines).toEqual([`처리 중단 (FileNotFoundError: ${message}). 상세: ${log}. 자동 재시도 금지.\n`]);
  expect(readFileSync(log, "utf8")).toStartWith(`--- ${iso(SLOT + 5 * MINUTE)} ['vote', '${result.vote}']\n`);
});

test("previews: one retry, 404 and 410 skip at once, redirects are refused, a page without a title is skipped", async () => {
  const sleeps: number[] = [];
  const run = deps({ sleep: async (ms) => void sleeps.push(ms) });
  const answers: Record<string, ({ status: number; body: Uint8Array } | Error)[]> = {
    a: [new Error("timeout"), { status: 200, body: bytes(page("두 번째에 열림")) }],
    b: [{ status: 404, body: bytes("") }],
    c: [{ status: 302, body: bytes("") }, { status: 302, body: bytes("") }],
    d: [{ status: 200, body: bytes("<p>no title</p>") }],
    e: [{ status: 500, body: bytes("") }, new Error("reset")],
  };
  fetchPage = (url) => {
    const next = answers[url].shift()!;
    if (next instanceof Error) throw next;
    return next;
  };
  expect(await w.publicPreview(run, "a")).toEqual(["두 번째에 열림", "", 0, 0]);
  expect(await w.publicPreview(run, "b")).toBeNull();
  expect(await w.publicPreview(run, "c")).toBeNull();
  expect(await w.publicPreview(run, "d")).toBeNull();
  expect(await w.publicPreview(run, "e")).toBeNull();
  expect(pages).toEqual(["a", "a", "b", "c", "c", "d", "e", "e"]);
  expect(sleeps).toEqual([2000, 2000, 2000]);
});

test("collection stops on a failed, partial, malformed or out-of-shape answer", async () => {
  const row = (changes: Record<string, unknown> = {}) => ({ log_id: w.logIdAt(SLOT), sent_at: SLOT / 1000, message: URL, ...changes });
  const idTwoMinutesOffSentTime = w.logIdAt(SLOT - 2 * MINUTE);
  const cases: [w.ExecResult, string][] = [
    [done("[]", 1), "카톡 수집 실패 또는 일부 누락"],
    [done("", 1, '{"error":"KakaoTalk LOGINLIST rejected (status -500)"}'), "카톡 수집 실패 또는 일부 누락"],
    [done("", 1, '{"error":"KakaoTalk LOGINLIST invalid access token (status -950)"}'), w.KAKAO_LOGIN_NEEDED],
    [done("", 1, "status -950"), w.KAKAO_LOGIN_NEEDED],
    [done("[]", 0, "warning: may be incomplete"), "카톡 수집 실패 또는 일부 누락"],
    [done(JSON.stringify([row()]), 0, "[agent-kakaotalk] Warning: message fetch capped at 50 pages. Results may be incomplete."), "카톡 수집 실패 또는 일부 누락"],
    [done('{"messages": []}'), "카톡 응답 형식 오류"],
    [done(JSON.stringify([row({ log_id: "x1" })])), "카톡 메시지 ID 오류"],
    [done(JSON.stringify([row({ message: "no link", log_id: "x1" })])), "카톡 메시지 ID 오류"],
    [done(JSON.stringify([row({ log_id: idTwoMinutesOffSentTime })])), "카톡 메시지 ID 규칙 불일치"],
    [done(JSON.stringify([row({ log_id: "11" })])), "카톡 메시지 ID 규칙 불일치"],
  ];
  for (const [answer, message] of cases) {
    execute = () => answer;
    expect([message, (await failure(w.collect(deps(), SLOT - HOUR, SLOT))).message]).toEqual([message, message]);
  }
  execute = () => done("not json");
  expect((await failure(w.collect(deps(), SLOT - HOUR, SLOT))).name).toBe("JSONDecodeError");
  execute = (argv) => done(JSON.stringify(Array.from({ length: Number(argv.at(-2)) }, () => row({ message: "" }))));
  expect((await failure(w.collect(deps(), SLOT - HOUR, SLOT))).message).toBe("수집 구간을 전부 확인하지 못함");
});

test("start runs at once for the minute it is given (:20 and :40 too), after 3000 as well, and manual is now", async () => {
  const slept: number[] = [];
  execute = quietRoom;
  const quick = deps({ sleep: async (ms) => void slept.push(ms) });
  for (const slot of [nov28Kst(13, 20), nov28Kst(13, 40)]) {
    clock.now = () => slot + MINUTE;
    calls = [];
    expect(await w.run(quick, iso(slot))).toBe("조건에 맞는 새 후보 없음");
    expect(calls.map((call) => call.argv[0])).toEqual(["/fake/kakao", "/fake/kakao"]);
  }
  addMutualNeighbors(3000);
  const oddHourSlot = nov28Kst(13, 50);
  clock.now = () => oddHourSlot + 30 * MINUTE;
  calls = [];
  expect(await w.run(quick, iso(oddHourSlot))).toBe("조건에 맞는 새 후보 없음");
  expect(calls.length).toBe(2);
  clock.now = () => SLOT + 5 * MINUTE;
  calls = [];
  expect(await w.run(quick, "manual")).toBe("조건에 맞는 새 후보 없음");
  expect(calls.map((call) => call.argv[0])).toEqual(["/fake/kakao", "/fake/kakao"]);
  expect(slept).toEqual([]);
});

test("one pick per slot, however many ballots and whenever they are voted within two hours", async () => {
  fetchPage = () => ({ status: 200, body: bytes(page("글")) });
  execute = (argv) => {
    if (argv[0] === "/fake/kakao") return done(JSON.stringify([{ log_id: w.logIdAt(SLOT), sent_at: SLOT / 1000, message: `${URL} ${OTHER}` }]));
    if (argv[0] === "/fake/aside") return done(response());
    return done('{"ok":true}');
  };
  const run = deps();
  const firstBallot = JSON.parse(await w.run(run, iso(SLOT)));
  const secondBallot = JSON.parse(await w.run(run, iso(SLOT)));
  expect([firstBallot.posts.length, secondBallot.posts.length]).toEqual([2, 2]);
  clock.now = () => SLOT + 50 * MINUTE;
  expect(await w.vote(run, firstBallot.vote, "54E 11E")).toContain("공감 완료");
  clock.now = () => SLOT + 100 * MINUTE;
  expect(await w.vote(run, secondBallot.vote, "54E 11E")).toBe("이미 처리한 회차");
  expect(db.all("SELECT post_url, slot FROM actions")).toEqual([{ post_url: URL, slot: iso(SLOT) }]);
});

test("other slots pick on their own even when picked at the same instant", () => {
  seed();
  seed(OTHER, "2");
  const next = SLOT + 20 * MINUTE;
  expect(w.selectSlot(db, comments, SLOT, [URL])[0]?.[1]).toBe(URL);
  expect(w.selectSlot(db, comments, next, [OTHER])[0]?.[1]).toBe(OTHER);
  expect(w.selectSlot(db, comments, SLOT, [OTHER])).toEqual([null, "이미 처리한 회차"]);
  expect(db.all("SELECT blog_id, slot FROM actions ORDER BY slot")).toEqual([{ blog_id: "example", slot: iso(SLOT) }, { blog_id: "second", slot: iso(next) }]);
  const recordThatAsideLeftThePostAlone = (slot: number) => db.run("UPDATE actions SET action_result='skipped' WHERE slot=?", iso(slot));
  recordThatAsideLeftThePostAlone(next);
  const limitOfFreedSlot = w.slotLimit(db, next);
  expect(limitOfFreedSlot).toBeUndefined();
});

test("missing settings stop a run before any access; dry-run needs none", async () => {
  const bare = deps({ config: w.loadConfig({ HOME: root }, dbFile), open: () => { throw new Error("DB"); } });
  expect(await w.run(bare, "dry-run")).toBe("슬롯 형식이 아니거나 테스트 입력으로 건너뜀");
  const stop = await failure(w.run(bare, iso(SLOT)));
  expect([stop.name, stop.message]).toEqual(["Stop", `설정 누락: kakaoRoom, naverBlogId, asideProfile, asideModelFile (${path.join(root, "workflow-config.json")})`]);
  writeFileSync(path.join(root, "model.json"), JSON.stringify({ current: "switch-model" }));
  const retiredSettings = { asideAccount: "old" };
  writeFileSync(
    path.join(root, "workflow-config.json"),
    JSON.stringify({ kakaoRoom: "r", naverBlogId: "id_1", ...retiredSettings, asideProfile: "p", asideModelFile: path.join(root, "model.json") }),
  );
  const config = w.loadConfig({ HOME: root, REELS_OUTREACH_KAKAO: "/k" }, dbFile);
  expect([config.kakaoCli, config.asideCli, config.model, w.configProblem(config, ["kakaoRoom", "asideProfile", "asideModelFile", "naverBlogId"])]).toEqual(["/k", path.join(root, ".local/bin/aside"), "switch-model", undefined]);
  writeFileSync(path.join(root, "model.json"), "broken");
  expect(w.loadConfig({}, dbFile).model).toBe(w.FALLBACK_MODEL);
  expect(w.reelsArgv({ HOME: root })).toEqual([path.join(root, ".local/bin/reels")]);
  expect(w.reelsArgv({ REELS_CLI: '["/app","/cli/reels.mjs"]' })).toEqual(["/app", "/cli/reels.mjs"]);
});

test("the prompts carry the configured blog id and the post URL", () => {
  const task = w.asideTask(URL, OWNER_BLOG_ID);
  expect(task.startsWith(URL + " 한 글만.")).toBe(true);
  expect(task).toContain(`reply_author_is_${OWNER_BLOG_ID}(각 boolean)`.replace("(각", ", reply_exact_text(각"));
  expect(task.includes("{")).toBe(false);
  expect(w.verifyTask('{"url": "x"}', OWNER_BLOG_ID)).toEndWith('검사할 데이터: {"url": "x"}');
});

test("number formatting and the HTML subset match Python", () => {
  expect([4, 4.5, 0, 10, 1e-5, 1234567, 0.1 + 0.2].map(w.formatG)).toEqual(["4", "4.5", "0", "10", "1e-05", "1.23457e+06", "0.3"]);
  expect(unescape("a&amp;b &lt;&gt; &#54620;&#xAE00; &nbsp;&amp &unknown; &#0;")).toBe("a&b <> 한글 \u{a0}& &unknown; \u{fffd}");
  const preview = new Preview();
  preview.feed(
    "<P CLASS='x se-text-paragraph'>첫 문단<p class=se-text-paragraph>둘째 &quot;문단&quot; 입니다 길게</p>" +
      "<p class=\"se-text-paragraph\">짧음</p><!-- <p class=\"se-text-paragraph\">주석 속 문단입니다</p> -->" +
      "<script type=\"text/data\" data-module=\"{&quot;type&quot;:&quot;v2_video&quot;,&quot;data&quot;:{&quot;originalWidth&quot;:&quot;1920&quot;,&quot;originalHeight&quot;:1080.7}}\"></script>" +
      "<script data-module='{\"type\":\"v2_video\",\"data\":{\"originalWidth\":0,\"originalHeight\":9}}'>if (a < b) {}</script>" +
      "<meta property=og:title content='  제목\n  여러   줄 '/>",
  );
  expect([preview.paragraphs, preview.videos, preview.vertical, preview.meta]).toEqual([["둘째 \"문단\" 입니다 길게"], 1, 0, { "og:title": "제목 여러 줄" }]);
});

test("a like counts only with an off start, one click and an on state after reopening (test_like_*)", () => {
  const states = (changes: Record<string, unknown>) => w.asideResult(response(changes), URL, OWNER_BLOG_ID)[1];
  expect(states({})).toEqual(["done", "done", "done"]);
  const off = w.asideResult(response({ like: "unknown", like_visible_after_reload: false }), URL, OWNER_BLOG_ID);
  expect([off[0], off[1]]).toEqual(["partial", ["unknown", "done", "done"]]);
  const claimedDoneButOffAfterReload = { like: "done", like_visible_after_reload: false };
  const claimedDoneWithoutClick = { like: "done", like_clicked: false };
  expect(states(claimedDoneButOffAfterReload)[0]).toBe("unknown");
  expect(states(claimedDoneWithoutClick)[0]).toBe("unknown");
  expect(states({ like: "unknown", like_clicked: false })[0]).toBe("none");
  expect(states({ like_was_on_initially: null })[0]).toBe("unknown");
  expect(states({ like_was_on_initially: undefined, like: "none", like_clicked: false })[0]).toBe("none");
  expect(states({ like_was_on_initially: undefined, like: "none", like_clicked: true })[0]).toBe("unknown");
  expect(states({ like_was_on_initially: "false", like: "done" })[0]).toBe("unknown");
});

test("a heart that was already on skips every action (test_existing_like_skips_every_action)", () => {
  const [status, states, comment] = w.asideResult(response({ like_was_on_initially: true, like_clicked: false }), URL, OWNER_BLOG_ID);
  expect([status, states, comment]).toEqual(["skipped", ["none", "none", "none"], ""]);
});

test("the Aside task asks for the like evidence the result is judged by", () => {
  const task = w.asideTask(URL, OWNER_BLOG_ID);
  for (const part of ["like_was_on_initially", "like_clicked", "like_visible_after_reload", "처음에 꺼져 있을 때만", `reply_author_is_${OWNER_BLOG_ID}`])
    expect(task).toContain(part);
  expect(task).not.toContain("{blog}");
});

test("the Aside task does not stop on a bare 이웃추가 mark and never opens the pending screen", () => {
  const task = w.asideTask(URL, OWNER_BLOG_ID);
  const proceedOnBareNeighborMark = ["장부에서 이미 서로이웃·신청 대기로 기록된 곳을 뺀 후보", "신청 중·서로이웃 표시가 없으면 신청 대기가 아닌 것으로 보고 진행", "request=none"];
  const guards = ["대기 화면 확인(신청 취소) 금지", "각각 최대 1회", "하트 상태를 확실히 읽을 수 없으면 아무것도 누르지 않고 중단", "광고·체험단 홍보 전용", "로그인 요구·CAPTCHA·제한 경고면 쓰기 전 중단"];
  for (const part of [...proceedOnBareNeighborMark, ...guards]) expect(task).toContain(part);
});

test("a 402 is retried only when nothing shows that a session may have started", () => {
  const proc = (stderr: string, stdout = "", code = 1) => ({ code, stdout: new TextEncoder().encode(stdout), stderr: new TextEncoder().encode(stderr) });
  for (const safe of ["Error: 402 Payment Required", "402 Payment Required", "\x1b[31mError\x1b[0m: insufficient credits (402)\n"])
    expect(w.creditExhausted(proc(safe))).toBe(true);
  for (const unsafe of [
    proc("created new session: abc123\nError: 402 Payment Required"),
    proc("opening the blog\nError: 402 Payment Required"),
    proc("Error: 402 Payment Required", "created new session: abc123"),
    proc("", "Error: 402 Payment Required"),
    proc("Error: 402 Payment Required", "", 0),
    proc("\u2022 Error aside API error (402): 402 \"Insufficient credits\""),
    proc(""),
  ])
    expect(w.creditExhausted(unsafe)).toBe(false);
});

