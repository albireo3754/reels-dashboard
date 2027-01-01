import test from "node:test";
import assert from "node:assert/strict";
import { tick, readOperations } from "../../src/backend/scheduler/operations";
import {
  summarize,
  priority,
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
  assert.ok(!JSON.stringify(problem).includes("timeout"));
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
