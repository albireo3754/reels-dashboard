export const workflowSnapshotVersion = 2;
export const workflowProgressStatuses = ["ready", "blocked", "waiting"] as const;
export const workflowWaitReasons = ["input", "review", "task", "adopt"] as const;
export type WorkflowProgress = {
  status: (typeof workflowProgressStatuses)[number];
  waitingOn: (typeof workflowWaitReasons)[number] | null;
  updatedAt: string;
};

/** Allowlist only. Author notes, run IDs, workspaces and error detail stay on the Mac. */
export function publicWorkflowProgress(entry: {
  channel?: unknown; status?: unknown; waitingOn?: unknown; updatedAt?: unknown;
}): WorkflowProgress | null {
  const { channel, status, updatedAt } = entry;
  if (channel !== "blog" || (status !== "ready" && status !== "blocked" && status !== "waiting") ||
    typeof updatedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(updatedAt) || !Number.isFinite(Date.parse(updatedAt))) return null;
  const waitingOn = status === "waiting" ? workflowWaitReasons.find(reason => reason === entry.waitingOn) ?? null : null;
  return { status, waitingOn, updatedAt:new Date(updatedAt).toISOString() };
}

export function workflowProgressLabel(value: WorkflowProgress): string {
  if (value.status === "ready") return "블로그 워크플로: 최종 검수 완료";
  if (value.status === "blocked") return "블로그 워크플로: 보류";
  if (value.waitingOn === "input") return "블로그 워크플로: 입력 대기";
  if (value.waitingOn === "review") return "블로그 워크플로: 검토 대기";
  if (value.waitingOn === "adopt") return "블로그 워크플로: 기존 결과 확인 중";
  return "블로그 워크플로: 작업 대기";
}

export function bridgeConnected(checkedAt: string | null | undefined, now: number): boolean {
  if (!checkedAt) return false;
  const age = now - Date.parse(checkedAt);
  return age >= -5_000 && age < 45_000;
}

/** Connectivity and equality are independent: a healthy heartbeat is not a sync receipt. */
export function revisionState(projected: string | null | undefined, accepted: string | null | undefined, projectedAt: string | null | undefined) {
  return !projected || !projectedAt ? "unknown" : projected === accepted ? "current" : "pending";
}
