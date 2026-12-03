// Sites instruction runner for the mobile bridge. The bridge claims instructions
// that anyone with Site access sent, launches each one as a visible Paseo agent and
// reports a verified result back. Instruction text never enters argv or logs;
// only ids and fixed status codes are logged.
//
// This file is the public entry point (`bridge.mjs`, the local E2E and the unit
// tests import it). The implementation is split by responsibility under
// `./instruction-runner/`; every name exported here is unchanged, so callers and
// existing imports keep working.
export {
  PASEO_BIN,
  RESULT_MAX_BYTES,
  SUMMARY_MAX,
  QUESTION_MAX,
  MASKED_LINE,
} from "./instruction-runner/shared";
export type {
  EndLevel,
  NotReadyReason,
  Readiness,
  ErrorCode,
  FinalStatus,
} from "./instruction-runner/shared";

export {
  defaultConfig,
  parseConfig,
  loadConfig,
} from "./instruction-runner/config";
export type {
  InstructionConfig,
  LoadedConfig,
} from "./instruction-runner/config";

export { childEnv, execText } from "./instruction-runner/exec";
export type { Exec } from "./instruction-runner/exec";

export { interpretConsole, detectScreenLock } from "./instruction-runner/screen-lock";
export type { LockState } from "./instruction-runner/screen-lock";

export { agentEnded, PaseoLauncher } from "./instruction-runner/launcher";
export type {
  LaunchSpec,
  AgentInfo,
  Launcher,
} from "./instruction-runner/launcher";

export {
  buildPreamble,
  buildResultRequest,
} from "./instruction-runner/preamble";
export type { PreambleInput } from "./instruction-runner/preamble";

export {
  isSuspicious,
  validateResult,
  readResultFile,
} from "./instruction-runner/result";
export type { AgentResult } from "./instruction-runner/result";

export {
  occupiesSlot,
  acquireDispatchLock,
  writePrivateFile,
  validTarget,
} from "./instruction-runner/ledger";
export type { Final, Ledger } from "./instruction-runner/ledger";

export {
  ApiError,
  conflictOutcome,
  createInstructionApi,
} from "./instruction-runner/api";
export type {
  StatusBody,
  ClaimedItem,
  InstructionApi,
  RawRequest,
} from "./instruction-runner/api";

export { InstructionRunner } from "./instruction-runner/runner";
export type { RunnerOptions } from "./instruction-runner/runner";
