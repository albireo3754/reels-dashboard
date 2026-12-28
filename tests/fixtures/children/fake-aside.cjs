const fs = require("node:fs"), path = require("node:path");
const { spawn } = require("node:child_process");

const dir = process.env.FAKE_ASIDE_DIR, mode = process.env.FAKE_ASIDE_MODE || "ok";
const args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify(args) + "\n");

const sessions = path.join(dir, "sessions.txt");
if (args[0] === "session" && args[1] === "list") {
  process.stdout.write(fs.existsSync(sessions) ? fs.readFileSync(sessions, "utf8") : "");
  process.exit(0);
}
if (args[0] === "session" && args[1] === "stop") {
  fs.appendFileSync(path.join(dir, "stopped.txt"), args[2] + "\n");
  console.log("ok");
  process.exit(0);
}
const exec = args.indexOf("exec");
if (exec < 0 || exec !== args.length - 2) {
  console.log("error: unknown option '" + args[0] + "'");
  process.exit(0);
}
const prompt = args[exec + 1];
const handoff = /인계 문서 (\S+)/.exec(prompt)[1];
const runId = /- runId: (\S+)/.exec(fs.readFileSync(handoff, "utf8"))[1];

const newSessionId = () => "Sess" + Math.random().toString(36).slice(2, 12).padEnd(10, "x");
const titleAsideGivesASession = prompt.slice(0, 50);
const sessionRow = (id, title = titleAsideGivesASession) =>
  id + "  running  persistent  " + title + "  2026-11-25T09:10:00.000Z\n";
const someoneElsesRow = () => sessionRow(newSessionId(), "다른 작업");
const listSessions = (...rows) => fs.appendFileSync(sessions, rows.join(""));
const listOwnSession = () => listSessions(sessionRow(newSessionId()));
const announce = (id) => fs.writeFileSync(path.join(dir, "announced.txt"), id);

const stayAlive = () => setInterval(() => {}, 1000);
const startHelperIgnoringSigterm = (stdio) =>
  spawn(process.execPath, [path.join(__dirname, "ignore-sigterm.mjs"), path.join(dir, "child.pid")], { stdio });

const report = (extra) =>
  "```json\n" +
  JSON.stringify({
    runId, accountVerified: true, accepted: 1, visited: 1, commented: 1, liked: 1,
    records: [{ postUrl: "https://blog.naver.com/example-blog/223000000001", action: "create", status: "posted" }],
    blocked: null,
    ...extra,
  }) +
  "\n```";
const finish = (text) => {
  process.stdout.write("브라우저 작업 진행\n" + text + "\n");
  process.exit(0);
};
const withOwnSession = (run) => () => {
  listOwnSession();
  run();
};

const modes = {
  ok: withOwnSession(() => finish(report({}))),
  "two-sessions": () => {
    listSessions(sessionRow(newSessionId()), sessionRow(newSessionId()));
    finish(report({}));
  },
  "unknown-option": withOwnSession(() => {
    process.stderr.write("error: unknown option '--permission'\n");
    finish(report({}));
  }),
  "no-json": withOwnSession(() => finish("완료했어요.")),
  secret: withOwnSession(() => finish("Authorization: Bearer example-token-123\n" + report({}))),
  "run-id-mismatch": withOwnSession(() => finish(report({ runId: "r_other" }))),
  "missing-record": withOwnSession(() =>
    finish(report({ records: [{ postUrl: "https://m.blog.naver.com/example-blog/223000000999" }] })),
  ),
  captcha: withOwnSession(() =>
    finish(report({
      accepted: 0, visited: 0, commented: 0, liked: 0, records: [], accountVerified: false,
      blocked: { code: "captcha", detail: "보안 확인" },
    })),
  ),
  hang: withOwnSession(stayAlive),
  "hang-foreign": () => {
    listSessions(someoneElsesRow());
    stayAlive();
  },
  "hang-ignore-term": () => {
    process.on("SIGTERM", () => {});
    listOwnSession();
    stayAlive();
  },
  "foreign-session": () => {
    listSessions(someoneElsesRow());
    setTimeout(listOwnSession, 150);
    setTimeout(() => finish(report({})), 400);
  },
  retitled: () => {
    const id = newSessionId();
    listSessions(someoneElsesRow(), sessionRow(id, "blog-neighbor-loop 인계 작업 1회 수행"));
    announce(id);
    const signInWarningInColor = "\x1b[33mWarning:\x1b[0m Aside needs sign-in again for this account.\n";
    const sessionLineInColor = "\x1b[2mcreated new session: " + id + "\x1b[0m\n";
    const echoedFileQuotingACliError = "read_file > 폴더 접근이 거부되면(`Operation not permitted`) 접근 허용을 요청한다.\n";
    process.stdout.write(signInWarningInColor + sessionLineInColor);
    finish(echoedFileQuotingACliError + report({}));
  },
  "split-session": () => {
    const id = newSessionId();
    announce(id);
    const [startOfId, restOfId] = [id.slice(0, -3), id.slice(-3)];
    process.stdout.write("created new session: " + startOfId);
    setTimeout(() => {
      process.stdout.write(restOfId + "\n" + report({}) + "\n");
      process.exit(0);
    }, 60);
  },
  "child-ignores-term": withOwnSession(() => {
    startHelperIgnoringSigterm("ignore");
    stayAlive();
  }),
  "exit-leaves-child": withOwnSession(() => {
    startHelperIgnoringSigterm("inherit");
    finish(report({}));
  }),
};
if (!modes[mode]) {
  console.log("unknown fake mode");
  process.exit(3);
}
modes[mode]();
