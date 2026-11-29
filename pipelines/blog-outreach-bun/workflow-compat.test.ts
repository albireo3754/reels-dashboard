// Python ↔ Bun equivalence of the scheduled run: the same fake KakaoTalk, Aside and reels programs, the
// same public pages and the same clock drive run.py (through a harness that patches its module constants,
// as test_run.py does) and this port; their output, prompts, Dashboard records and DB rows must match.
// Skipped when run.py or the Python runtime is missing (REELS_TEST_WORKFLOW_DIR, REELS_TEST_PYTHON).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { openDb, openReadonly } from "./bun-sqlite";
import { clock, isoSeconds as iso } from "./db";
import { Preview } from "./html-preview";
import * as w from "./workflow";

const workflowDir = process.env.REELS_TEST_WORKFLOW_DIR || path.join(homedir(), "OpenBot/Shared/blog-outreach");
const python = process.env.REELS_TEST_PYTHON || path.join(homedir(), ".local/share/automation-python/runtime/bin/python3");
const runPy = path.join(workflowDir, "run.py");
const available = existsSync(python) && existsSync(runPy);
// The blog id run.py checks comment authors against; read from it so it never lives in this repository.
const blog = available ? (/author_blog_id"\) != "([A-Za-z0-9_-]+)"/.exec(readFileSync(runPy, "utf8"))?.[1] ?? "") : "";

const MINUTE = 60_000;
const SLOT = Date.UTC(2026, 10, 28, 5); // 14:00 KST
const NOW = SLOT + 5 * MINUTE;
const ROOM = "room-1";
const POST_A = "https://blog.naver.com/alpha_blog/223000000001";
const CANON_A = "https://m.blog.naver.com/alpha_blog/223000000001";
const POST_B = "https://blog.naver.com/PostView.naver?blogId=beta_blog&logNo=223000000002";
const CANON_B = "https://m.blog.naver.com/beta_blog/223000000002";
const POST_C = "https://m.blog.naver.com/gamma_blog/223000000003";
const articleA =
  '<html><head><meta property="og:title" content="성수동 &amp; 파스타   맛집 😋"><meta property="og:description" content="설명"></head><body>' +
  '<p class="se-text-paragraph">오늘은 친구와 성수동에 다녀왔어요 &#x1F35D; 정말로요</p>' +
  '<p class="se-text-paragraph"><span>이 글은 업체로부터 음식을 제공받아 작성했습니다.</span></p>' +
  '<p class="se-text-paragraph">짧다</p>' +
  '<script type="text/data" class="__se_module_data" data-module=\'{"type":"v2_video","data":{"originalWidth":"1080","originalHeight":1920}}\'></script>' +
  '<script data-module="{&quot;type&quot;:&quot;v2_video&quot;,&quot;data&quot;:{&quot;originalWidth&quot;:1920,&quot;originalHeight&quot;:1080}}"></script>' +
  "</body></html>";
const pages: Record<string, [number, string]> = { [CANON_A]: [200, articleA], [CANON_B]: [404, ""] };
const messages = [
  { log_id: 11, sent_at: (SLOT - 30 * MINUTE) / 1000, message: `새 글 ${POST_A}?fromRss=true 짧은 링크 https://naver.me/abcd` },
  { log_id: "12", sent_at: (SLOT - 20 * MINUTE) / 1000 + 0.25, message: POST_B },
  { log_id: 13, sent_at: (SLOT - 10 * MINUTE) / 1000, message: "링크 없음" },
  { log_id: 14, sent_at: (SLOT - 3 * 60 * MINUTE) / 1000, message: POST_C },
];

type Fakes = { root: string; kakao: string; aside: string; reels: string };
type Outcome = { code: number; out: string };

let roots: string[] = [];
beforeEach(() => (roots = []));
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A private root with fake programs; both runtimes get one with the same path length. */
function fakes(answers: { kakao?: string; kakaoExit?: number; aside?: string; verify?: string; reels?: string }): Fakes {
  const root = mkdtempSync(path.join(tmpdir(), "outreach-equal-"));
  roots.push(root);
  const write = (name: string, body: string) => {
    const file = path.join(root, name);
    writeFileSync(file, body);
    chmodSync(file, 0o755);
    return file;
  };
  write("kakao.out", answers.kakao ?? "[]");
  write("aside.out", answers.aside ?? "");
  write("verify.out", answers.verify ?? "");
  write("reels.out", answers.reels ?? '{"ok": true}');
  return {
    root,
    kakao: write("kakao", `#!/bin/sh\nprintf '%s\\n' "$*" >> '${root}/kakao.log'\ncat '${root}/kakao.out'\nexit ${answers.kakaoExit ?? 0}\n`),
    aside: write(
      "aside",
      `#!/bin/sh\nfor last; do :; done\nprintf '%s\\n---\\n' "$*" >> '${root}/aside.log'\ncase "$last" in\n  "읽기 전용 검증"*) cat '${root}/verify.out' ;;\n  *) cat '${root}/aside.out' ;;\nesac\n`,
    ),
    reels: write("reels", `#!/bin/sh\nprintf '%s|' "$*" >> '${root}/reels.log'\ncat >> '${root}/reels.log'\nprintf '\\n' >> '${root}/reels.log'\ncat '${root}/reels.out'\n`),
  };
}

const harness = `
import contextlib, io, json, sys, time, random
from datetime import datetime, timezone
spec = json.loads(sys.argv[1])
sys.path.insert(0, spec["dir"])
import run as w
FIXED = datetime.fromtimestamp(spec["now"] / 1000, timezone.utc)
class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return FIXED.astimezone(tz) if tz else FIXED.replace(tzinfo=None)
w.datetime = Clock
w.db.now = lambda: w.iso(FIXED)
if hasattr(w.outreach, "now"):
    w.outreach.now = w.db.now
w.KAKAO, w.ASIDE, w.REELS, w.ROOM = spec["kakao"], spec["aside"], spec["reels"], spec["room"]
w.ACCOUNT, w.PROFILE, w.MODEL = spec["account"], spec["profile"], spec["model"]
random.randrange = lambda n: 0
time.sleep = lambda s: None
class Page:
    def __init__(self, body): self.body = body
    def read(self, n): return self.body[:n]
    def __enter__(self): return self
    def __exit__(self, *a): return False
class Opener:
    def open(self, url, timeout):
        status, html = spec["pages"].get(url, [404, ""])
        if status != 200:
            raise w.HTTPError(url, status, "x", {}, None)
        return Page(html.encode())
w.build_opener = lambda *a: Opener()
if spec["argv"][0] == "preview":
    out = []
    for html in spec["argv"][1:]:
        p = w.Preview(); p.feed(html)
        out.append([p.meta, p.videos, p.vertical, p.paragraphs, p.excerpt()])
    print(json.dumps(out, ensure_ascii=False)); sys.exit(0)
sys.argv = ["run.py", *spec["argv"]]
buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    code = w.main()
print(json.dumps({"code": code, "out": buf.getvalue()}, ensure_ascii=False))
`;

const env = (root: string) => {
  const values: Record<string, string | undefined> = { ...process.env, REELS_OUTREACH_DB: path.join(root, "data/outreach.sqlite"), REELS_USER_DATA: root, PYTHONDONTWRITEBYTECODE: "1" };
  delete values.REELS_CLI;
  return values;
};
const settings = { room: ROOM, account: "acct", profile: "profile", model: "test-model" };

function py(f: Fakes, argv: string[]): Outcome {
  const script = path.join(f.root, "harness.py");
  writeFileSync(script, harness);
  const spec = { dir: workflowDir, now: NOW, kakao: f.kakao, aside: f.aside, reels: f.reels, pages, argv, ...settings };
  const result = spawnSync(python, ["-B", script, JSON.stringify(spec)], { env: env(f.root), encoding: "utf8" });
  expect(result.stderr).toBe("");
  return JSON.parse(result.stdout);
}

async function bun(f: Fakes, argv: string[]): Promise<Outcome> {
  const dbFile = path.join(f.root, "data/outreach.sqlite");
  const deps: w.Deps = {
    env: env(f.root),
    dbFile,
    commentsFile: path.join(f.root, "blog-comments.json"),
    open: openDb,
    config: { file: "-", kakaoCli: f.kakao, asideCli: f.aside, kakaoRoom: ROOM, naverBlogId: blog, asideProfile: settings.profile, asideModelFile: "-", model: settings.model, fallbackModel: w.FALLBACK_MODEL },
    now: () => NOW,
    randrange: () => 0,
    sleep: async () => {},
    exec: w.runProcess,
    httpGet: async (url) => {
      const [status, html] = pages[url] ?? [404, ""];
      return { status, body: new TextEncoder().encode(html) };
    },
    tokenHex: () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join(""),
    reels: [f.reels],
  };
  const saved = clock.now;
  clock.now = () => NOW;
  try {
    let out = "";
    const code = await w.workflowMain(argv[0] as "start" | "vote", argv.slice(1), deps, (text) => (out += text));
    return { code, out };
  } finally {
    clock.now = saved;
  }
}

/** What both runtimes left behind, with their own root and the random ballot token taken out. */
function state(f: Fakes, outcomes: Outcome[]) {
  const read = (name: string) => (existsSync(path.join(f.root, name)) ? readFileSync(path.join(f.root, name), "utf8") : "");
  const db = existsSync(path.join(f.root, "data/outreach.sqlite")) ? openReadonly(path.join(f.root, "data/outreach.sqlite")) : undefined;
  const rows = db
    ? {
        blogs: db.all("SELECT blog_id, neighbor_status FROM blogs ORDER BY blog_id"),
        posts: db.all("SELECT post_url, blog_id, log_no, title FROM posts ORDER BY post_url"),
        messages: db.all("SELECT source_room, sender, message_text, sent_at FROM messages ORDER BY sent_at"),
        scores: db.all("SELECT post_url, food_score, reels_score, total_score, status, is_ad_spam, reason FROM scores ORDER BY post_url"),
        actions: db.all("SELECT post_url, blog_id, action_result, comment_text, neighbor_status, note FROM actions ORDER BY post_url"),
      }
    : null;
  db?.close();
  const clean = (text: string) => text.split(f.root).join("<root>").replace(/[0-9a-f]{24}/g, "<token>");
  // The port leaves out run.py's --account (Aside's own default account) and adds --permission
  // full-access (the repository owner's standing instruction); run.py does neither. Those are the
  // deliberate argv differences, so they are taken out before comparing.
  const asideLog = (text: string) =>
    clean(text).split("--permission full-access ").join("").split(`--account ${settings.account} `).join("");
  return {
    outcomes: outcomes.map((outcome) => ({ code: outcome.code, out: clean(outcome.out) })),
    kakao: read("kakao.log"),
    aside: asideLog(read("aside.log")),
    reels: read("reels.log"),
    rows,
  };
}

async function both(answers: Parameters<typeof fakes>[0], steps: (run: (argv: string[]) => Promise<Outcome>, outcomes: Outcome[]) => Promise<void>) {
  const results = [];
  for (const runner of [py, bun]) {
    const f = fakes(answers);
    const outcomes: Outcome[] = [];
    await steps(async (argv) => {
      const outcome = await runner(f, argv);
      outcomes.push(outcome);
      return outcome;
    }, outcomes);
    results.push(state(f, outcomes));
  }
  expect(results[1]).toEqual(results[0]);
  return results[0];
}

const aside = (changes: Record<string, unknown>) =>
  JSON.stringify({
    url: CANON_A, like: "done", reply: "done", request: "done", reply_visible_after_reload: true, [`reply_author_is_${blog}`]: true,
    reply_exact_text: true, comment: "성수동 파스타 사진이 정말 맛있어 보여요!", neighbor: "requested", note: "확인", ...changes,
  });

test.skipIf(!available)("start previews new posts into a ballot and vote hands the pick to Aside, as in run.py", async () => {
  const seen = await both({ kakao: JSON.stringify(messages), aside: "로딩 중\n" + aside({}) + "\x1b[0m\n" }, async (run) => {
    const ballot = await run(["start", iso(SLOT)]);
    const token = JSON.parse(ballot.out).vote;
    await run(["vote", token, "43E"]);
    await run(["vote", token, "43E"]); // single use
    await run(["start", iso(SLOT)]); // the slot is taken
  });
  expect(seen.outcomes.map((outcome) => outcome.code)).toEqual([0, 0, 1, 0]);
  expect(JSON.parse(seen.outcomes[0].out).posts).toEqual([[1, "성수동 & 파스타 맛집 😋", "이 글은 업체로부터 음식을 제공받아 작성했습니다. / 오늘은 친구와 성수동에 다녀왔어요 🍝 정말로요", 2, 1]]);
  expect(seen.outcomes[1].out).toContain("공감 완료 · 댓글 완료 · 서이추 완료");
  expect(seen.reels).toContain('"postUrl": "' + CANON_A + '"');
  expect(seen.rows!.scores).toEqual([{ post_url: CANON_A, food_score: 4, reels_score: 3, total_score: 7, status: "eligible", is_ad_spam: 0, reason: "공개 글 단서·영상 구성 평가" }]);
});

test.skipIf(!available)("an unconfirmed reply, its read-only recheck and a failed Dashboard record read the same", async () => {
  const seen = await both(
    {
      kakao: JSON.stringify(messages),
      aside: aside({ reply_exact_text: false, comment: "", attempt_comment: "사진이 맛있어 보여요", note: "토스트만 보임", neighbor: "unknown", request: "unknown" }),
      verify: JSON.stringify({ url: CANON_A, found: true, author_blog_id: blog, comment_text: "사진이 맛있어 보여요", display_time: null, comment_id: "c-1" }),
      reels: "not json",
    },
    async (run) => {
      const token = JSON.parse((await run(["start", iso(SLOT)])).out).vote;
      await run(["vote", token, "33H"]); // hold: nothing to pick
    },
  );
  expect(seen.outcomes[1].out).toBe("조건에 맞는 새 후보 없음\n");
  const again = await both(
    {
      kakao: JSON.stringify(messages),
      aside: aside({ reply_exact_text: false, comment: "", attempt_comment: "사진이 맛있어 보여요", note: "토스트만 보임", neighbor: "unknown", request: "unknown" }),
      verify: JSON.stringify({ url: CANON_A, found: true, author_blog_id: blog, comment_text: "사진이 맛있어 보여요", display_time: null, comment_id: "c-1" }),
      reels: "not json",
    },
    async (run) => {
      const token = JSON.parse((await run(["start", iso(SLOT)])).out).vote;
      await run(["vote", token, "50E"]);
    },
  );
  expect(again.outcomes[1].out).toContain("제출 응답 미확인. 재열기에서 작성자·전문 확인 (시각 미표시, ID c-1)");
  expect(again.outcomes[1].out).toEndWith(" · Dashboard 기록 확인 필요\n");
});

test.skipIf(!available)("stops and skips print the same lines", async () => {
  const seen = await both({ kakao: "[]", kakaoExit: 3 }, async (run) => {
    await run(["start", "dry-run"]);
    await run(["start", "2026-11-28T14:00:00"]);
    await run(["start", iso(SLOT)]);
    await run(["vote", "nothex", "55E"]);
    await run(["vote", "0123456789abcdef01234567", "55E"]);
  });
  expect(seen.outcomes.map((outcome) => outcome.out.split(" (")[0].trim())).toEqual([
    "예약 회차 밖이거나 테스트 입력으로 건너뜀",
    "예약 회차 밖이거나 테스트 입력으로 건너뜀",
    "카톡 수집 실패 또는 일부 누락",
    "평가 번호 오류",
    "처리 중단",
  ]);
});

test.skipIf(!available)("the public page parser reads the same title, excerpt and videos", () => {
  const samples = [
    articleA,
    '<p class="se-text-paragraph">방문 전 &lt;예약&gt; 필수&nbsp;입니다<br>메뉴는 둘<P class="se-text-paragraph">협찬 아님 광고 아님 그냥 기록</p>',
    "<meta property='og:title' content=\"  여러\n줄   제목 \"/><meta property=og:description content=설명><p class='se-text-paragraph'>주문한 음식이 정말 맛있었다</p>",
    '<p class="se-text-paragraph">script 안 <script>var a = "<p>";</script>도 문단에 들어간다</p><!-- <p class="se-text-paragraph">주석은 빠진다 정말</p> -->',
    '<script data-module=\'{"type":"v2_video","data":{"originalWidth":"x","originalHeight":5}}\'></script><script data-module=\'{"type":"v2_video","data":[]}\'></script><script data-module=\'{"type":"v2_video","data":{"originalWidth":5.9,"originalHeight":true}}\'></script>',
  ];
  const f = fakes({});
  writeFileSync(path.join(f.root, "harness.py"), harness);
  const result = spawnSync(python, ["-B", path.join(f.root, "harness.py"), JSON.stringify({ dir: workflowDir, now: NOW, kakao: "", aside: "", reels: "", pages, argv: ["preview", ...samples], ...settings })], { env: env(f.root), encoding: "utf8" });
  expect(result.stderr).toBe("");
  const fromBun = samples.map((html) => {
    const preview = new Preview();
    preview.feed(html);
    return [preview.meta, preview.videos, preview.vertical, preview.paragraphs, preview.excerpt()];
  });
  expect(fromBun).toEqual(JSON.parse(result.stdout));
});
