export type Health =
  | "정상"
  | "실행중"
  | "대기"
  | "확인"
  | "누락"
  | "실패"
  | "건너뜀"
  | "미확인"
  | "지연";
export type Tick = {
  at: number;
  state: Health;
  /** Hash that groups repeats of one failure. */
  cause?: string;
  hint?: string;
  /** Redacted failure message, shown as is. */
  reason?: string;
};
export type Routine = {
  name: string;
  owner: string;
  next: number;
  history: Tick[];
  state: Health;
  advice?: string;
  count: number;
};
export type Activity = {
  name: string;
  status: string;
  items: string[];
  offline?: boolean;
};
export interface Operations {
  at: number;
  ledgerAt?: number;
  routines: Routine[];
  sources: Activity[];
  requests: string[];
  issues: string[];
  cpu: number | null;
  diskGiB: number | null;
  cost: number | null;
  unpriced: number;
}
export type OperationsBridge = { read(): Promise<Operations> };
export function summarize(
  name: string,
  owner: string,
  next: number,
  history: Tick[],
  now: number,
): Routine {
  const ticks = [...history].sort((a, b) => b.at - a.at).slice(0, 12);
  const last = ticks[0];
  let state: Health = last?.state ?? (next > now ? "대기" : "미확인");
  let count = 0,
    advice: string | undefined;
  if (state === "실패") {
    for (const t of ticks) {
      if (t.state !== "실패" || t.cause !== last.cause) break;
      count++;
    }
    if (last.hint) advice = last.hint;
    else if (count >= 2)
      advice = last.cause
        ? "같은 원인의 첫 실패부터 로그와 입력값을 확인하세요."
        : "실패 원인이 기록되지 않았습니다. 실행 로그를 비교하세요.";
  }
  if (state === "누락")
    advice =
      "예약 시각과 실행 기록을 대조하고, 절전 또는 실행기 중단 여부를 확인하세요.";
  if (state === "실행중" && now - last.at > 3600000) {
    state = "지연";
    advice =
      "시작 후 1시간이 지났습니다. 마지막 단계에 진척이 있는지 확인하세요.";
  }
  if (next && next < now - 900000 && (!last || last.at < next)) {
    state = "지연";
    advice =
      "다음 예약 시각이 15분 넘게 지났습니다. 실행기와 예약 갱신을 확인하세요.";
  }
  if (advice && state === "실패") state = "확인";
  return { name, owner, next, history: ticks, state, advice, count };
}
/**
 * Jobs of ours in `launchctl list` whose last run failed and that are not running now. The ledger follows
 * only the blog jobs, so the others used to fail without a word on any screen.
 */
export function failedJobs(list: string): { label: string; exit: number }[] {
  return list.split("\n").flatMap((line) => {
    const [pid, status, label = ""] = line.trim().split(/\s+/);
    const exit = Number(status);
    return pid === "-" && exit && /^com\.(rosy|pray)\./.test(label) ? [{ label, exit }] : [];
  });
}
/** The newest run when it failed, whatever the routine's state was raised to. */
export function latestFailure(r: Routine): Tick | undefined {
  return r.history[0]?.state === "실패" ? r.history[0] : undefined;
}
export function priority(r: Routine) {
  return r.advice
    ? 0
    : r.state === "실패" || r.state === "지연"
      ? 1
      : r.state === "실행중"
        ? 2
        : 3;
}
export function recommendationText(r: Routine) {
  return [
    r.name + " · " + r.owner + " · " + r.state,
    r.advice,
    "실행 이력과 실제 결과를 대조해서 원인과 최소 수정안을 알려주세요. 게시·전송은 반복하지 마세요.",
  ]
    .filter(Boolean)
    .join("\n");
}
