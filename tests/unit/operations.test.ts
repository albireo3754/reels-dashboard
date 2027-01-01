import test from "node:test";
import assert from "node:assert/strict";
import { exitReason, tick, readOperations } from "../../src/backend/scheduler/operations";
import {
  summarize,
  priority,
  latestFailure,
  recommendationText, failedJobs } from "../../src/domain/scheduler/operations";

const summarizeRuns = (...runs: ReturnType<typeof tick>[]) =>
  summarize("수집", "worker", 0, runs, 100);
const failed = tick(2, "failed", "timeout 30");
test("advice groups repeated causes, clears after recovery and escalates auth immediately", () => {
  assert.equal(summarizeRuns(failed).advice, undefined);
  assert.equal(
    summarizeRuns(failed, tick(1, "failed", "offline")).advice,
    undefined,
  );
  const problem = summarizeRuns(tick(1, "failed", "timeout 20"), failed);
  assert.equal(problem.count, 2);
  assert.equal(problem.state, "확인");
  assert.match(recommendationText(problem), /반복하지/);
  assert.equal(
    summarizeRuns(...problem.history, tick(3, "done", null)).advice,
    undefined,
  );
  assert.equal(summarizeRuns(tick(3, "failed", "401 login")).state, "확인");
  assert.ok(priority(problem) < priority(summarizeRuns(failed)));
});
test("a failed run carries its recorded reason, redacted and bounded; other runs carry none", () => {
  assert.equal(failed.reason, "timeout 30");
  assert.equal(tick(1, "failed", null).reason, undefined);
  assert.equal(tick(1, "done", "timeout").reason, undefined);
  const { reason = "" } = tick(
    1,
    "failed",
    "실패\n https://example.com/a?b=1 someone@example.com " + ["", "Users", "someone", "x"].join("/") + " password=hunter2secret " + "가".repeat(900),
  );
  assert.doesNotMatch(reason, /example\.com|someone|hunter2|\n/);
  assert.ok([...reason].length <= 300);
});
test("the latest failure is what a row shows, and it clears after recovery", () => {
  assert.equal(latestFailure(summarizeRuns(tick(1, "failed", "old"), failed)), failed);
  assert.equal(latestFailure(summarizeRuns(failed, tick(3, "done", null))), undefined);
  const overdue = summarize("수집", "worker", 50, [failed], 900051);
  assert.equal(overdue.state, "지연");
  assert.equal(latestFailure(overdue), failed);
});
test("a launchd failure without a message falls back to its exit code", () => {
  assert.equal(exitReason("exit=2"), "종료 코드 2");
  assert.equal(exitReason("no_recent_post"), undefined);
});
test("separate missed, skipped, overdue and unknown. Keep only twelve newest attempts", () => {
  assert.equal(summarizeRuns(tick(1, "missed", null)).state, "누락");
  assert.equal(summarizeRuns(tick(1, "skipped", null)).state, "건너뜀");
  assert.equal(summarizeRuns(tick(1, "unknown", null)).state, "미확인");
  assert.equal(summarize("name", "worker", 2, [], 900003).state, "지연");
  const r = summarizeRuns(
    ...Array.from({ length: 16 }, (_, i) => tick(i, "done", null)),
  );
  assert.equal(r.history.length, 12);
  assert.equal(r.history[0].at, 15);
});
test("demo is isolated and has all source slots", async () => {
  const data = await readOperations(true);
  assert.equal(data.sources.length, 6);
  assert.deepEqual(data.issues, ["예시 데이터"]);
  assert.equal(data.routines[0].state, "확인");
});

test("a launchd job of ours that ended badly is named, a running or foreign one is not", () => {
  const list = [
    "PID\tStatus\tLabel",
    "-\t1\tcom.rosy.reels-blog-reader",
    "-\t0\tcom.rosy.blog-comment24h",
    "93390\t75\tcom.pray.restarted-and-alive",
    "-\t78\tcom.example.other",
  ].join("\n");
  assert.deepEqual(failedJobs(list), [{ label: "com.rosy.reels-blog-reader", exit: 1 }]);
});
