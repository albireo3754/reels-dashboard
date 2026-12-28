import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  escalateAfterTimeout,
  groupsSignals,
  signalProcessGroup,
  stopChild,
  trackProcessGroup,
  untrackProcessGroup,
} from "../src/process-group.js";

const hasPosixProcessGroups = groupsSignals();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function script(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`, "utf8");
  chmodSync(file, 0o755);
  return file;
}

async function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("조건이 시간 안에 성립하지 않았습니다");
    await sleep(25);
  }
}

test("the parent-exit listeners are added once and removed with the last group", { skip: !hasPosixProcessGroups }, () => {
  const before = {
    sigint: process.listenerCount("SIGINT"),
    sigterm: process.listenerCount("SIGTERM"),
    sighup: process.listenerCount("SIGHUP"),
  };
  assert.equal(trackProcessGroup(undefined), false, "pid 가 없으면 추적하지 않습니다");
  assert.equal(trackProcessGroup(999_998), true);
  assert.equal(trackProcessGroup(999_999), true);
  assert.equal(process.listenerCount("SIGTERM"), before.sigterm + 1, "그룹이 둘이어도 리스너는 하나입니다");
  assert.equal(process.listenerCount("SIGINT"), before.sigint + 1);
  assert.equal(process.listenerCount("SIGHUP"), before.sighup + 1);

  untrackProcessGroup(999_999);
  assert.equal(process.listenerCount("SIGTERM"), before.sigterm + 1, "마지막 그룹이 남아 있으면 유지합니다");
  untrackProcessGroup(999_998);
  assert.equal(process.listenerCount("SIGTERM"), before.sigterm);
  assert.equal(process.listenerCount("SIGINT"), before.sigint);
  assert.equal(process.listenerCount("SIGHUP"), before.sighup);

  untrackProcessGroup(999_997);
  untrackProcessGroup(undefined);
  assert.equal(process.listenerCount("SIGTERM"), before.sigterm, "모르는 pid 는 아무것도 바꾸지 않습니다");
});

test("stopChild ends the group a spawned child leads, grandchild included", { skip: !hasPosixProcessGroups }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "callshorts-group-"));
  const ticks = path.join(dir, "ticks.log");
  const tree = script(
    dir,
    "tree.sh",
    [`( while :; do echo tick >> "${ticks}"; sleep 0.1; done ) &`, "sleep 60"].join("\n"),
  );
  const child = spawn(tree, [], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
  const grouped = trackProcessGroup(child.pid);
  assert.equal(grouped, true, "새 그룹의 리더로 띄운 자식을 추적해야 합니다");
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));

  await waitFor(() => existsSync(ticks));
  stopChild(child, grouped, "SIGKILL");
  await closed;
  untrackProcessGroup(child.pid);

  const stopped = readFileSync(ticks, "utf8").length;
  await sleep(400);
  assert.equal(readFileSync(ticks, "utf8").length, stopped, "손자 프로세스가 남아 계속 돌고 있습니다");
});

test("a child that is not a group leader is stopped on its own", { skip: !hasPosixProcessGroups }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "callshorts-single-"));
  const child = spawn(script(dir, "single.sh", "sleep 60"), [], { stdio: ["ignore", "ignore", "ignore"] });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })),
  );

  stopChild(child, false, "SIGKILL");
  const ended = await closed;
  assert.equal(ended.code, null);
  assert.equal(ended.signal, "SIGKILL");
});

test("signalling a group that is already gone is silent", { skip: !hasPosixProcessGroups }, () => {
  assert.doesNotThrow(() => signalProcessGroup(999_999, "SIGTERM"));
});

test("a timeout escalates SIGTERM, SIGKILL and finally gives up", async () => {
  const events: string[] = [];
  await new Promise<void>((resolve) => {
    escalateAfterTimeout({
      timeoutMs: 40,
      graceMs: 40,
      closeWaitMs: 40,
      onTimeout: () => events.push("timeout"),
      stop: (signal) => events.push(signal),
      onGiveUp: () => {
        events.push("give-up");
        resolve();
      },
    });
  });
  assert.deepEqual(events, ["timeout", "SIGTERM", "SIGKILL", "give-up"]);
});

test("cancelling the escalation before the deadline leaves the child alone", async () => {
  const events: string[] = [];
  const cancel = escalateAfterTimeout({
    timeoutMs: 30,
    graceMs: 30,
    closeWaitMs: 30,
    stop: (signal) => events.push(signal),
    onGiveUp: () => events.push("give-up"),
  });
  cancel();
  await sleep(150);
  assert.deepEqual(events, []);
});

test("cancelling after SIGTERM stops the rest of the escalation", async () => {
  const events: string[] = [];
  let cancel: (() => void) | undefined;
  cancel = escalateAfterTimeout({
    timeoutMs: 30,
    graceMs: 100,
    closeWaitMs: 30,
    stop: (signal) => {
      events.push(signal);
      const childEndedInTime = signal === "SIGTERM";
      if (childEndedInTime) cancel?.();
    },
    onGiveUp: () => events.push("give-up"),
  });
  await sleep(300);
  assert.deepEqual(events, ["SIGTERM"], "자식이 먼저 끝났다면 SIGKILL 까지 갈 이유가 없습니다");
});
