// Shared vocabulary of the Sites instruction runner: byte limits, status codes and
// the shapes used to validate ids, option values and modes. `../instructions.ts`
// remains the public entry point; every module in this folder is internal to it.
export const PASEO_BIN = "/opt/homebrew/bin/paseo";
export const RESULT_MAX_BYTES = 16 * 1024;
export const SUMMARY_MAX = 2000;
export const QUESTION_MAX = 500;
export const MASKED_LINE = "(경로·민감 문자열이 있어 가렸어요)";

export type EndLevel = "draft" | "review_applied" | "pre_publish" | "pre_merge";
export type NotReadyReason = "disabled" | "launcher_down" | "locked" | "busy";
export type Readiness =
  | { ready: true; slots: number }
  | { ready: false; reason: NotReadyReason };
export type ErrorCode =
  | "PERMISSION_PENDING"
  | "LAUNCH_FAILED"
  | "RESULT_MISSING"
  | "RESULT_INVALID"
  | "TIMEOUT"
  | "BRIDGE_DISABLED"
  | "THREAD_LOST"
  | "THREAD_BUSY"
  | "AGENT_FAILED";
export type FinalStatus = "done" | "needs_user" | "failed";
export type AgentName = "makima" | "reze";

export const END_LEVELS: readonly EndLevel[] = [
  "draft",
  "review_applied",
  "pre_publish",
  "pre_merge",
];
export const END_LABEL: Record<EndLevel, string> = {
  draft: "초안",
  review_applied: "리뷰 반영",
  pre_publish: "게시 직전 패키지",
  pre_merge: "앱 병합 전",
};
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const OPTION_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
export const FORBIDDEN_MODE = /bypass|full|danger|yolo|skip/i;
