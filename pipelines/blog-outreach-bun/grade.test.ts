import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "./bun-sqlite";
import { clock, isoSeconds as iso } from "./db";
import { formatGrades, gradeMain } from "./grade";
import { ingest } from "./outreach";
import * as w from "./workflow";

const SLOT = Date.UTC(2026, 10, 28, 5);
const NOW = SLOT + 5 * 60_000;
const URLS = ["https://m.blog.naver.com/first_blog/11", "https://m.blog.naver.com/second_blog/22"];
let root: string;
let external: string[][];

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "outreach-grade-"));
  external = [];
  clock.now = () => NOW;
});
afterEach(() => {
  clock.now = () => Date.now();
  rmSync(root, { recursive: true, force: true });
});

function balance(over: Record<string, unknown> = {}) {
  const observed = { observedAt: iso(NOW - 60_000), expiresAt: iso(NOW + 86_400_000), totalUsd: 100, remainingUsd: 60, exclusiveSpend: true, ...over };
  writeFileSync(path.join(root, "meeting-credit-observations.json"), JSON.stringify({ openai: observed, claude: observed }), { mode: 0o600 });
}
function deps(gradeApi: string | undefined = "openai", env: Record<string, string> = {}): w.Deps {
  const dbFile = path.join(root, "blog-outreach", "outreach.sqlite");
  return {
    env: { REELS_USER_DATA: root, OPENAI_API_KEY: "sk-proj-fake", ANTHROPIC_API_KEY: "sk-ant-apifake", ...env },
    dbFile,
    commentsFile: path.join(root, "blog-comments.json"),
    open: openDb,
    config: { file: "-", kakaoCli: "/fake/kakao", asideCli: "/fake/aside", naverBlogId: "example_owner", asideProfile: "p", asideModelFile: "/m", model: "m", fallbackModel: "m", gradeApi },
    now: () => NOW,
    sleep: async () => {},
    exec: async (argv) => {
      external.push(argv);
      return { code: 1, stdout: new Uint8Array(), stderr: new Uint8Array() };
    },
    httpGet: async () => {
      throw new Error("live HTTP");
    },
    tokenHex: () => "0123456789abcdef01234567",
    reels: ["/fake/reels"],
  };
}
const posts = [[1, "첫 글", "발췌", 1, 1], [2, "둘째 글", "발췌", 0, 0]];
function ingestPostsAsStartDoes(run: w.Deps) {
  const db = openDb(run.dbFile);
  ingest(db, URLS.map((url, index) => ({ source_room: "r", message_id: String(index), sent_at: iso(SLOT - 60_000), message_text: url })));
  db.close();
}
function ballot(run: w.Deps) {
  ingestPostsAsStartDoes(run);
  return w.saveBallot(run, SLOT, URLS, URLS, posts);
}
const answer = { grades: [{ id: 2, food: 0, reels: 0, flag: "E" }, { id: 1, food: 4, reels: 3, flag: "H" }] };
const usage = { input_tokens: 1000, output_tokens: 100 };
const openai = (value: unknown = answer, status = "completed") => ({ status, usage, output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(value) }] }] });
function provider(body: unknown, status = 200) {
  const calls: { url: string; body: string; authorization: string | null }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body), authorization: new Headers(init.headers).get("authorization") });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return { calls, fetcher };
}
async function grade(run: w.Deps, token: string, fetcher: typeof fetch) {
  let out = "";
  const code = await gradeMain(token, run, (text) => (out += text), { fetch: fetcher });
  expect(code).toBe(0);
  return JSON.parse(out);
}
const journal = () => {
  try {
    return readFileSync(path.join(root, "meeting-credit-reservations.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  } catch {
    return [];
  }
};

test("start's ballot is graded once, voted once by the caller, and grade itself acts on nothing", async () => {
  balance();
  const run = deps();
  const token = ballot(run);
  const api = provider(openai());
  const result = await grade(run, token, api.fetcher);
  expect(result).toEqual({ ok: true, grades: "43H 00H" });
  expect(api.calls.map((call) => call.url)).toEqual(["https://api.openai.com/v1/responses"]);
  expect(api.calls[0].body).toContain("첫 글");
  for (const secret of ["first_blog", "example_owner", "sk-proj"]) expect(api.calls[0].body).not.toContain(secret);
  expect(journal().map((entry) => entry.type)).toEqual(["reserve", "settle"]);
  expect(external).toEqual([]);
  const ballotAwaitingVote = `vote-${token}.json`;
  expect(readdirSync(w.pendingDir(run))).toContain(ballotAwaitingVote);

  const holdGrades = result.grades.split(" ");
  let report = "";
  const code = await w.workflowMain("vote", [token, ...holdGrades], run, (text) => (report += text));
  expect([code, report.trim()]).toEqual([0, "조건에 맞는 새 후보 없음"]);
  expect(report.trim()).toBe("조건에 맞는 새 후보 없음");
  const spentBallotCode = await w.workflowMain("vote", [token, ...holdGrades], run, () => {});
  expect(spentBallotCode).toBe(1);
  expect(external).toEqual([]);
});

test("claude answers through the same contract", async () => {
  balance();
  const run = deps("claude");
  const api = provider({ stop_reason: "tool_use", usage, content: [{ type: "tool_use", input: answer }] });
  expect(await grade(run, ballot(run), api.fetcher)).toEqual({ ok: true, grades: "43H 00H" });
  expect(api.calls[0].url).toBe("https://api.anthropic.com/v1/messages");
});

test("the key saved in the app's settings is the one this command sends, ahead of the environment", async () => {
  const saved = "sk-proj-" + "a".repeat(40);
  writeFileSync(path.join(root, "api-keys.json"), JSON.stringify({ openai: saved }), { mode: 0o600 });
  const environments: Record<string, string>[] = [{ OPENAI_API_KEY: "", REELS_API_CREDENTIALS_FILE: "" }, { OPENAI_API_KEY: "sk-proj-fake" }];
  for (const env of environments) {
    const run = deps("openai", env);
    const api = provider(openai());
    expect(await grade(run, ballot(run), api.fetcher)).toEqual({ ok: true, grades: "43H 00H" });
    expect(api.calls.map((call) => call.authorization)).toEqual([`Bearer ${saved}`]);
    rmSync(w.pendingDir(run), { recursive: true });
  }
});

test("off or an unusable ballot never call the provider; a low or expired balance reading still does", async () => {
  const api = provider(openai());
  balance();
  const off = deps(undefined);
  off.config.gradeApi = undefined;
  expect(await grade(off, ballot(off), api.fetcher)).toEqual({ ok: false, fallback: "off" });
  rmSync(w.pendingDir(off), { recursive: true });
  expect(await grade(deps(), "0123456789abcdef01234567", api.fetcher)).toEqual({ ok: false, fallback: "no-ballot" });
  for (const over of [{ remainingUsd: 10 }, { expiresAt: iso(NOW - 1000) }]) {
    balance(over);
    const run = deps();
    const sent = provider(openai());
    expect(await grade(run, ballot(run), sent.fetcher)).toEqual({ ok: true, grades: "43H 00H" });
    expect(sent.calls.length).toBe(1);
    rmSync(w.pendingDir(run), { recursive: true });
  }
  balance();
  const late = deps();
  const token = ballot(late);
  expect(await grade({ ...late, now: () => SLOT + 3 * 3_600_000 }, token, api.fetcher)).toEqual({ ok: false, fallback: "expired" });
  expect(api.calls).toEqual([]);
});

test("every provider failure leaves the ballot for the agent after exactly one call", async () => {
  const one = (id: number, over: Record<string, unknown> = {}) => ({ id, food: 3, reels: 2, flag: "E", ...over });
  const cases: [string, unknown, number, string][] = [
    ["401", {}, 401, "http 401"],
    ["500", {}, 500, "http 500"],
    ["not json", "<html>", 200, "bad-response"],
    ["incomplete", openai(answer, "incomplete"), 200, "bad-response"],
    ["missing post", openai({ grades: [one(1)] }), 200, "bad-response"],
    ["same post twice", openai({ grades: [one(1), one(1)] }), 200, "bad-response"],
    ["out of range", openai({ grades: [one(1), one(2, { food: 6 })] }), 200, "bad-response"],
    ["bad flag", openai({ grades: [one(1), one(2, { flag: "X" })] }), 200, "bad-response"],
  ];
  balance();
  for (const [name, body, status, fallback] of cases) {
    const run = deps();
    const token = ballot(run);
    const api = provider(body, status);
    expect([name, await grade(run, token, api.fetcher)]).toEqual([name, { ok: false, fallback }]);
    expect(await grade(run, token, api.fetcher)).toEqual({ ok: false, fallback: "already-tried" });
    expect(api.calls.length).toBe(1);
    expect(readdirSync(w.pendingDir(run))).toContain(`vote-${token}.json`);
    rmSync(w.pendingDir(run), { recursive: true });
  }
  expect(external).toEqual([]);
});

test("two grade runs at once pay once; a network error says nothing about the key", async () => {
  balance();
  const run = deps();
  const token = ballot(run);
  const api = provider(openai());
  const both = await Promise.all([grade(run, token, api.fetcher), grade(run, token, api.fetcher)]);
  expect(both.filter((result) => result.ok).length).toBe(1);
  expect(api.calls.length).toBe(1);
  rmSync(w.pendingDir(run), { recursive: true });
  const broken = (async () => {
    throw new Error("sk-proj-fake refused");
  }) as unknown as typeof fetch;
  expect(await grade(run, ballot(run), broken)).toEqual({ ok: false, fallback: "network" });
});

test("formatGrades keeps ballot order and the zero-score rule", () => {
  expect(formatGrades(answer, 2)).toBe("43H 00H");
  expect(formatGrades(null, 1)).toBeUndefined();
  expect(formatGrades({ grades: [] }, 1)).toBeUndefined();
});

test("start keeps the post cards in the ballot only while grading is on", async () => {
  for (const [api, keys] of [["openai", ["slot", "urls", "pending", "posts"]], [undefined, ["slot", "urls", "pending"]]] as const) {
    const run = deps(api);
    run.config.gradeApi = api;
    run.httpGet = async () => ({ status: 200, body: new TextEncoder().encode('<meta property="og:title" content="글">') });
    const db = openDb(run.dbFile);
    try {
      const out = JSON.parse(await w.prepare(run, db, run.commentsFile, SLOT, [{ source_room: "r", message_id: String(api), sent_at: iso(SLOT - 60_000), message_text: URLS[0] }]));
      expect(Object.keys(JSON.parse(readFileSync(path.join(w.pendingDir(run), `vote-${out.vote}.json`), "utf8")))).toEqual([...keys]);
    } finally {
      db.close();
    }
    rmSync(path.dirname(run.dbFile), { recursive: true, force: true });
  }
});
