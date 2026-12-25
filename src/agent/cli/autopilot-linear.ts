import type { AutopilotConfig } from "../../domain/autopilot/autopilot";
import type { Project } from "../../domain/content/project";
import { errorMessage } from "../../shared/lib/errors";
import {
  addLinearKey, keychainAccount, keychainService, linearFailureHint, refreshLinear, removeLinearKey,
  type LinearDeps, type LinearFailure, type LinearRefresh,
} from "../../backend/planning/linear-source";
import { PlanningStore } from "../../backend/planning/planning-store";
import type { Planning } from "../../domain/planning/planning";
import { CliError, exitCodes } from "./outcome";
import { loadSources, storeOf, type AutopilotContext, type AutopilotDeps } from "./autopilot-shared";

const linearDepsOf = (deps: AutopilotDeps): LinearDeps => {
  if (!deps.linear) throw new CliError("INTERNAL", "Linear 연결 도구가 준비되지 않았어요.", { retry: "no" });
  return { runner: deps.linear.runner, fetch: deps.linear.fetch, now: deps.now };
};
const readLinearSettings = async (ctx: AutopilotContext, deps: AutopilotDeps) =>
  (await storeOf(ctx, deps).readConfig().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 설정을 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); })).linear;

export type Recheck =
  | { ok: true; issues: number; syncedAt: string }
  | { ok: false; reason: string; detail?: string };
/**
 * The strict check right before work is reserved or a model starts. It always asks the Linear API (model-free),
 * saves the result like any refresh and returns sources whose `linear` is what the API said just now, with the
 * Dashboard re-read from disk. A failed, incomplete or unauthenticated read is a failure: without a fresh read
 * there is no honest occupancy, and a connector-synced copy alone never allows an automatic start. Returns
 * undefined only when no Linear tools were injected (tests); the default dependencies always have them.
 */
export async function strictRecheck(ctx: AutopilotContext, deps: AutopilotDeps, config: AutopilotConfig): Promise<{ result: Recheck; sources?: { planning: Planning; projects: Project[] } } | undefined> {
  if (!deps.linear) return undefined;
  const fetched = await refreshLinear(ctx.root, config.linear, linearDepsOf(deps), { dryRun: false })
    .catch((error): LinearRefresh => ({ ok: false, reason: "linear_incomplete", detail: errorMessage(error).slice(0, 200) }));
  if (!fetched.ok)
    return { result: { ok: false, reason: fetched.reason, detail: [fetched.detail, linearFailureHint[fetched.reason]].filter(Boolean).join(" — ") } };
  let loaded: { planning: Planning; projects: Project[] };
  try { loaded = await loadSources(ctx.root); } catch (error) { return { result: { ok: false, reason: "state_unreadable", detail: errorMessage(error) } }; }
  return {
    result: { ok: true, issues: fetched.summary.issues, syncedAt: fetched.summary.syncedAt },
    sources: { planning: { ...loaded.planning, linear: fetched.linear }, projects: loaded.projects },
  };
}

/**
 * The tick's model-free refresh. It reads the Linear copy's age and only goes to the API once the copy is
 * at least half of `staleAfterMinutes` old, so a cheap tick does not call Linear every time. It runs outside
 * the state lock; the planning write is guarded by its revision check. Without a Keychain key it fails with
 * `linear_auth_missing`: a copy that a Claude connector session synced by hand is still used while it is
 * fresh, but it cannot be renewed automatically.
 */
export function linearRefreshHook(ctx: AutopilotContext, deps: AutopilotDeps): NonNullable<AutopilotDeps["refreshPlanning"]> {
  return async ({ now, staleAfterMinutes }) => {
    const planning = await new PlanningStore(ctx.root).get();
    const syncedAt = planning.linear ? Date.parse(planning.linear.syncedAt) : Number.NEGATIVE_INFINITY;
    if (now.getTime() - syncedAt < (staleAfterMinutes * 60_000) / 2) return { ok: true, refreshed: false, checked: false };
    const result = await refreshLinear(ctx.root, await readLinearSettings(ctx, deps), linearDepsOf(deps), { dryRun: false });
    if (!result.ok) return { ok: false, reason: result.reason, detail: [result.detail, linearFailureHint[result.reason]].filter(Boolean).join(" — ") };
    return { ok: true, refreshed: result.saved, checked: true, summary: { ...result.summary } };
  };
}

const linearError = (failure: Extract<LinearRefresh, { ok: false }>, stored = false) => new CliError(
  failure.reason.toUpperCase(),
  `${stored ? "키는 저장했지만 확인에 실패했어요. " : ""}${failure.reason}${failure.detail ? ` (${failure.detail})` : ""}`,
  { hint: linearFailureHint[failure.reason as LinearFailure], exitCode: exitCodes.toolError, retry: failure.reason === "linear_rate_limited" ? "wait" : "no", writeOutcome: "not_applied" },
);

/** `reels autopilot refresh-linear [--dry-run]`: counts and states only, never titles or the key. */
export async function refreshLinearCommand(ctx: AutopilotContext, options: { dryRun: boolean }, deps: AutopilotDeps): Promise<unknown> {
  const result = await refreshLinear(ctx.root, await readLinearSettings(ctx, deps), linearDepsOf(deps), options);
  if (!result.ok) throw linearError(result);
  return { dryRun: options.dryRun, saved: result.saved, ...result.summary, ...(result.note ? { note: result.note } : {}) };
}

const connectSteps = [
  "터미널(TTY)에서 `reels autopilot connect-linear`를 직접 실행하세요. macOS가 키 입력을 직접 받아요(입력은 화면에 보이지 않아요).",
  "키는 Linear Settings > Account > Security & access의 personal API key(읽기 전용 권한)예요. 채팅·명령줄 인자에 붙여 넣지 마세요.",
];
/**
 * `reels autopilot connect-linear`: terminal only. Runs `security add-generic-password -U -s <service> -a <account> -w`
 * with `-w` as the last argument and no value, attached to the terminal, so macOS asks for the secret itself.
 * Afterwards a dry-run refresh confirms the key and prints only the issue and state counts.
 */
export async function connectLinear(ctx: AutopilotContext, deps: AutopilotDeps): Promise<unknown> {
  const linear = linearDepsOf(deps);
  if (!ctx.interactive)
    throw new CliError("USAGE", "connect-linear는 대화형 터미널에서만 실행해요. 이 환경에서는 키 입력을 받지 않고 아무것도 저장하지 않았어요.", { hint: connectSteps.join(" "), retry: "no" });
  const added = await addLinearKey(linear.runner);
  if (added.code !== 0)
    throw new CliError("LINEAR_KEYCHAIN_FAILED", `security add-generic-password가 exit ${added.code ?? "none"}로 끝나 키를 저장하지 못했어요.`, { retry: "no", writeOutcome: "not_applied", exitCode: exitCodes.toolError });
  const check = await refreshLinear(ctx.root, await readLinearSettings(ctx, deps), linear, { dryRun: true });
  if (!check.ok) throw linearError(check, true);
  return { connected: true, service: keychainService, account: keychainAccount, verified: true, issues: check.summary.issues, byState: check.summary.byState, next: ["reels autopilot refresh-linear --dry-run"] };
}

/** `reels autopilot disconnect-linear`: deletes only this tool's Keychain item. */
export async function disconnectLinear(deps: AutopilotDeps): Promise<unknown> {
  const { runner } = linearDepsOf(deps);
  const { removed, code } = await removeLinearKey(runner);
  if (removed) return { disconnected: true, service: keychainService, account: keychainAccount };
  if (code === 44) return { disconnected: false, reason: "not_found", service: keychainService, account: keychainAccount };
  throw new CliError("LINEAR_KEYCHAIN_FAILED", `security delete-generic-password가 exit ${code ?? "none"}로 끝났어요.`, { retry: "no", writeOutcome: "unknown", exitCode: exitCodes.toolError });
}
