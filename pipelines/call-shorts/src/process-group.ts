/**
 * 자식 프로세스 그룹의 수명. 전사 CLI(`transcribe.ts`)와 로컬 claude/codex 세션(`cli-sessions.ts`)이
 * 같은 계약을 씁니다.
 *
 * 자식은 POSIX 에서 새 프로세스 그룹의 리더로 띄웁니다(detached). `codex`·`whisperx` 처럼 손자를 두는
 * CLI 를 타임아웃에 끊을 때 직계 자식만 죽이면 손자가 고아로 남고, 그 손자가 stdout 파이프를 쥐고
 * 있으면 호출 자체가 끝나지 않습니다. 새 세션은 터미널 전경 그룹이 아니라 부모가 Ctrl-C 를 받아도
 * 그 신호를 받지 못하므로, 부모가 끝날 때 여기서 함께 정리합니다. Windows 는 그룹 신호가 없어
 * 직계 자식만 끊습니다.
 */
import type { ChildProcess } from "node:child_process";

/** 부모가 받으면 자식 그룹도 함께 정리하는 신호들. */
const PARENT_EXIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** 이 플랫폼에서 자식을 새 프로세스 그룹으로 띄울 수 있는지(Windows 는 그룹 신호가 없습니다). */
export const groupsSignals = (): boolean => process.platform !== "win32";

const liveGroups = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // 이미 끝났거나 그룹이 없습니다(ESRCH).
  }
}

const onParentExit: NodeJS.SignalsListener = (signal) => {
  for (const pid of liveGroups) signalGroup(pid, signal);
  liveGroups.clear();
  for (const name of PARENT_EXIT_SIGNALS) process.removeListener(name, onParentExit);
  // 리스너를 붙이면 Node 가 스스로는 죽지 않으므로, 남은 리스너가 없으면 기본 종료로 돌려 놓습니다.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
};

/** 자식의 그룹을 추적하기 시작합니다. 그룹 신호를 쓸 수 없거나 pid 가 없으면 추적하지 않고 false. */
export function trackProcessGroup(pid: number | undefined): boolean {
  if (pid === undefined || !groupsSignals()) return false;
  if (liveGroups.size === 0) for (const name of PARENT_EXIT_SIGNALS) process.on(name, onParentExit);
  liveGroups.add(pid);
  return true;
}

/** 추적을 끝냅니다. 마지막 그룹이었으면 부모 종료 리스너도 뗍니다. */
export function untrackProcessGroup(pid: number | undefined): void {
  if (pid === undefined || !liveGroups.delete(pid)) return;
  if (liveGroups.size === 0) for (const name of PARENT_EXIT_SIGNALS) process.removeListener(name, onParentExit);
}

/** 그룹째 신호를 보냅니다. 그룹이 이미 없으면(ESRCH) 조용히 넘어갑니다. */
export function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  signalGroup(pid, signal);
}

/** 그룹으로 띄운 자식이면 그룹째, 아니면 직계 자식만 멈춥니다. */
export function stopChild(
  child: Pick<ChildProcess, "pid" | "kill">,
  grouped: boolean,
  signal: NodeJS.Signals,
): void {
  if (grouped && child.pid !== undefined) signalGroup(child.pid, signal);
  else child.kill(signal);
}

/**
 * 타임아웃 뒤 정리 순서: `timeoutMs` 뒤 SIGTERM, `graceMs` 유예 뒤 SIGKILL, 그 뒤 `closeWaitMs` 안에
 * close 가 오지 않으면(그룹을 벗어난 손자가 파이프를 쥔 경우) `onGiveUp` 으로 호출을 확정합니다.
 * `onTimeout` 은 첫 신호 직전에 불립니다(호출부가 "타임아웃으로 끝났다"를 기록하는 자리).
 * 반환값을 부르면 남은 단계를 취소합니다 — 자식이 먼저 끝났을 때 씁니다.
 */
export function escalateAfterTimeout(options: {
  timeoutMs: number;
  graceMs: number;
  closeWaitMs: number;
  stop: (signal: NodeJS.Signals) => void;
  onTimeout?: () => void;
  onGiveUp: () => void;
}): () => void {
  let cancelled = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const timer = setTimeout(() => {
    if (cancelled) return;
    options.onTimeout?.();
    options.stop("SIGTERM");
    // stop 이 자식의 close 를 먼저 처리해 취소했을 수 있습니다.
    if (cancelled) return;
    grace = setTimeout(() => {
      if (cancelled) return;
      options.stop("SIGKILL");
      if (cancelled) return;
      giveUp = setTimeout(options.onGiveUp, options.closeWaitMs);
    }, options.graceMs);
  }, options.timeoutMs);
  return () => {
    cancelled = true;
    clearTimeout(timer);
    if (grace) clearTimeout(grace);
    if (giveUp) clearTimeout(giveUp);
  };
}
