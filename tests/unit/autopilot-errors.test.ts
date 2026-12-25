import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { AutopilotStore } from "../../src/backend/autopilot/autopilot-store";
import type { Reservation } from "../../src/domain/autopilot/autopilot";
import { autopilotCommand } from "../../src/agent/cli/offline/autopilot";
import { CliError, failureDocument } from "../../src/agent/cli/outcome";
import { run as runCli } from "../../src/agent/cli/run";

// What a caller of `reels autopilot` sees when the work itself fails: code, message, exit code, retry and
// write outcome.
type Context = Parameters<typeof autopilotCommand>[1];
type Deps = NonNullable<Parameters<typeof autopilotCommand>[3]>;
type Scope = Parameters<typeof autopilotCommand>[2];
type Linear = NonNullable<Deps["linear"]>;

const now = new Date("2026-11-16T05:00:00Z"); // Monday 14:00 KST
const SECRET = "synthetic-key";

async function makeRoot(t: test.TestContext, config: Record<string, unknown> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "autopilot-errors-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "autopilot"));
  await writeFile(path.join(root, "autopilot", "config.json"), JSON.stringify(config));
  return root;
}
const context = (root: string, extra: Partial<Context> = {}): Context => ({ root, env: { REELS_USER_DATA: root }, script: "/unused/reels.mjs", ...extra });
const deps = (extra: Partial<Deps> = {}): Deps => ({
  now: () => now,
  isAlive: pid => pid === process.pid,
  processStart: pid => (pid === process.pid ? "T0" : undefined),
  newId: () => "id",
  launch: async () => { throw new Error("nothing may start here"); },
  runModel: async () => { throw new Error("no model may run here"); },
  ...extra,
});
const linear = (status = 401, code: number | null = 0): Linear => ({
  runner: {
    capture: async args => ({ code, stdout: args[0] === "find-generic-password" && code === 0 ? SECRET : "" }),
    interactive: async () => ({ code }),
  },
  fetch: async () => ({ status, headers: { get: () => null }, json: async () => ({ errors: [{ message: "no" }] }) }),
});
/** The JSON error and exit code the CLI prints for this command. */
async function failure(args: string[], ctx: Context, given: Deps) {
  const scope: Scope = {};
  const error = await autopilotCommand(args, ctx, scope, given).then(() => assert.fail("the command must fail"), (e: unknown) => e);
  assert.ok(error instanceof CliError, `a CLI error, not ${String(error)}`);
  return failureDocument(error, scope).document.error;
}
const unreadable = (writeOutcome: string) => ({ code: "STORE_UNREADABLE", exitCode: 11, retry: "no", writeOutcome });

test("an unreadable planning or Dashboard file is STORE_UNREADABLE for every command that reads the queue", async t => {
  const root = await makeRoot(t);
  await writeFile(path.join(root, "planning.json"), "{ broken");
  for (const [args, outcome] of [
    [["status"], "none"], [["inbox"], "none"], [["today"], "not_applied"],
    [["run", "--manual", "linear:i1"], "not_applied"], [["execute", "--run", "r1"], "not_applied"],
  ] as const) {
    let out = "", err = "";
    const code = await runCli(["autopilot", ...args], {
      stdin: () => Readable.from([]), stdout: text => { out += text; }, stderr: text => { err += text; },
      env: { REELS_USER_DATA: root }, cwd: () => root,
    });
    const { message, ...rest } = JSON.parse(out).error;
    assert.equal(code, 11, args[0]);
    assert.deepEqual(rest, unreadable(outcome), args[0]);
    assert.match(message, /^Linear 또는 Dashboard 상태를 읽지 못했어요: ./, args[0]);
    assert.match(err, /^reels: STORE_UNREADABLE: Linear 또는 Dashboard 상태를/, args[0]);
  }
  // The tick keeps its own answer: a result with the same sentence as the reason, not a failure.
  const ticked = await autopilotCommand(["tick", "--dry-run", "--now", now.toISOString()], context(root), {}, deps());
  assert.equal((ticked.data as { result: string }).result, "state_unreadable");
  assert.match((ticked.data as { reason: string }).reason, /^Linear 또는 Dashboard 상태를 읽지 못했어요: ./);
});

test("the Linear commands report an unreadable config and missing Linear tools", async t => {
  const root = await makeRoot(t);
  const missing = { code: "INTERNAL", message: "Linear 연결 도구가 준비되지 않았어요.", exitCode: 1, retry: "no", writeOutcome: "unknown" };
  assert.deepEqual(await failure(["refresh-linear"], context(root), deps()), missing);
  assert.deepEqual(await failure(["refresh-linear", "--dry-run"], context(root), deps()), { ...missing, writeOutcome: "none" });
  assert.deepEqual(await failure(["connect-linear"], context(root), deps()), missing, "before the terminal check");
  assert.deepEqual(await failure(["disconnect-linear"], context(root), deps()), missing);

  await writeFile(path.join(root, "autopilot", "config.json"), "{ broken");
  for (const args of [["refresh-linear"], ["connect-linear"]]) {
    const { message, ...rest } = await failure(args, context(root, { interactive: true }), deps({ linear: linear() }));
    assert.deepEqual(rest, unreadable("not_applied"), args[0]);
    assert.match(message, /^autopilot 설정을 읽지 못했어요: ./, args[0]);
  }
  // The config is read before the Linear tools are looked for.
  assert.equal((await failure(["refresh-linear"], context(root), deps())).code, "STORE_UNREADABLE");
});

test("a failed Linear read keeps its code, hint, exit code and retry", async t => {
  const root = await makeRoot(t);
  const rejected = await failure(["refresh-linear"], context(root), deps({ linear: linear(401) }));
  assert.deepEqual(rejected, {
    code: "LINEAR_AUTH_INVALID", message: "linear_auth_invalid (HTTP 401)", exitCode: 4, retry: "no", writeOutcome: "not_applied",
    hint: "Linear가 저장된 API 키를 거절했어요. 키가 폐기됐으면 `reels autopilot connect-linear`로 새 키를 저장하세요.",
  });
  const limited = await failure(["refresh-linear", "--dry-run"], context(root), deps({ linear: linear(429) }));
  assert.deepEqual(limited, {
    code: "LINEAR_RATE_LIMITED", message: "linear_rate_limited (HTTP 429)", exitCode: 4, retry: "wait", writeOutcome: "none",
    hint: "Linear 호출 한도(429)에 걸렸어요. 재시도하지 않고 다음 tick까지 기다려요.",
  });
  const noKey = await failure(["refresh-linear"], context(root), deps({ linear: linear(401, 44) }));
  assert.deepEqual(noKey, {
    code: "LINEAR_AUTH_MISSING", message: "linear_auth_missing (keychain reels-dashboard-linear/linear read exit 44)", exitCode: 4, retry: "no", writeOutcome: "not_applied",
    hint: "Keychain에 Linear API 키가 없어요. `reels autopilot connect-linear`로 한 번 연결하세요. Claude 커넥터 재인증은 자동 갱신에 쓰이지 않아요.",
  });
  const stored = await failure(["connect-linear"], context(root, { interactive: true }), deps({ linear: linear(401) }));
  assert.deepEqual(stored, { ...rejected, message: `키는 저장했지만 확인에 실패했어요. ${rejected.message}` });
});

test("connect and disconnect report what the Keychain step did", async t => {
  const root = await makeRoot(t);
  assert.deepEqual(await failure(["connect-linear"], context(root), deps({ linear: linear() })), {
    code: "USAGE", exitCode: 2, retry: "no", writeOutcome: "not_applied",
    message: "connect-linear는 대화형 터미널에서만 실행해요. 이 환경에서는 키 입력을 받지 않고 아무것도 저장하지 않았어요.",
    hint: "터미널(TTY)에서 `reels autopilot connect-linear`를 직접 실행하세요. macOS가 키 입력을 직접 받아요(입력은 화면에 보이지 않아요). 키는 Linear Settings > Account > Security & access의 personal API key(읽기 전용 권한)예요. 채팅·명령줄 인자에 붙여 넣지 마세요.",
  });
  assert.deepEqual(await failure(["connect-linear"], context(root, { interactive: true }), deps({ linear: linear(401, 51) })), {
    code: "LINEAR_KEYCHAIN_FAILED", message: "security add-generic-password가 exit 51로 끝나 키를 저장하지 못했어요.", exitCode: 4, retry: "no", writeOutcome: "not_applied",
  });
  assert.deepEqual(await failure(["disconnect-linear"], context(root), deps({ linear: linear(401, null) })), {
    code: "LINEAR_KEYCHAIN_FAILED", message: "security delete-generic-password가 exit none로 끝났어요.", exitCode: 4, retry: "no", writeOutcome: "unknown",
  });
});

test("execute says whether the lock was missed before the run or after it", async t => {
  const root = await makeRoot(t);
  await writeFile(path.join(root, "autopilot", "config.json"), JSON.stringify({ execution: { workdir: root } }));
  const store = new AutopilotStore(root);
  const hold = () => writeFile(store.lockPath, JSON.stringify({ pid: process.pid, at: now.toISOString(), token: "someone-else", startedAt: "T0" }));
  // The lock wait is 30 seconds of wall clock; each reading of the clock moves it past that.
  let clock = Date.now();
  t.mock.method(Date, "now", () => (clock += 31_000));

  await hold();
  assert.deepEqual(await failure(["execute", "--run", "r1"], context(root), deps()), {
    code: "AUTOPILOT_BUSY", message: "상태 잠금을 얻지 못해 실행하지 않았어요.", exitCode: 6, retry: "wait", writeOutcome: "not_applied",
  });
  await rm(store.lockPath);

  const reservation: Reservation = {
    id: "r", key: "p1", mode: "manual", status: "running", runId: "r1", token: "tok", createdAt: "2026-11-16T04:00:00.000Z",
    leaseUntil: "2026-11-16T09:00:00.000Z", evidenceFingerprint: "e",
  };
  await store.writeState({ schemaVersion: 1, lastTick: null, paused: null, reservations: [reservation], order: null, previousOrder: null });
  await writeFile(path.join(root, "dashboard.json"), JSON.stringify({
    schemaVersion: 1, updatedAt: "2026-11-16T00:00:00.000Z",
    projects: [{ id: "p1", title: "Synthetic project", date: "2026-11-10", nextAction: "next", stage: "editing", publicURL: "", shared: false }],
  }));
  let models = 0;
  const lateHolder = deps({ runModel: async () => { models++; await hold(); return { code: 0, stdout: "", stderr: "" }; } });
  const env = { REELS_USER_DATA: root, REELS_AUTOPILOT_RUN_TOKEN: "tok" };
  assert.deepEqual(await failure(["execute", "--run", "r1"], context(root, { env }), lateHolder), {
    code: "AUTOPILOT_BUSY", message: "결과를 기록하지 못했어요. 실행기가 끝났으므로 다음 tick이 pid 사망을 확인하고 회수해요.", exitCode: 6, retry: "no", writeOutcome: "not_applied",
  });
  assert.equal(models, 1);
  assert.equal(JSON.parse(await readFile(store.statePath, "utf8")).reservations[0].status, "running", "nothing was settled");
});
