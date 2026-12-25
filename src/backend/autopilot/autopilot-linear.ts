import type { AutopilotConfig } from "../../domain/autopilot/autopilot";
import type { Project } from "../../domain/content/project";
import { errorMessage } from "../../shared/lib/errors";
import { linearFailureHint, refreshLinear, type LinearDeps, type LinearRefresh } from "../planning/linear-source";
import { PlanningStore } from "../planning/planning-store";
import type { Planning } from "../../domain/planning/planning";
import { AutopilotRefused, LinearReadFailed } from "./autopilot-error";
import { loadSources, storeOf, type AutopilotContext, type AutopilotDeps } from "./autopilot-shared";

export const linearToolsOf = (deps: AutopilotDeps): LinearDeps => {
  if (!deps.linear) throw new AutopilotRefused("LINEAR_TOOLS_MISSING", "Linear 연결 도구가 준비되지 않았어요.");
  return { runner: deps.linear.runner, fetch: deps.linear.fetch, now: deps.now };
};
const readLinearSettings = async (ctx: AutopilotContext, deps: AutopilotDeps) =>
  (await storeOf(ctx, deps).readConfig().catch(error => { throw new AutopilotRefused("STORE_UNREADABLE", `autopilot 설정을 읽지 못했어요: ${errorMessage(error)}`); })).linear;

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
  const fetched = await refreshLinear(ctx.root, config.linear, linearToolsOf(deps), { dryRun: false })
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
    const result = await refreshLinear(ctx.root, await readLinearSettings(ctx, deps), linearToolsOf(deps), { dryRun: false });
    if (!result.ok) return { ok: false, reason: result.reason, detail: [result.detail, linearFailureHint[result.reason]].filter(Boolean).join(" — ") };
    return { ok: true, refreshed: result.saved, checked: true, summary: { ...result.summary } };
  };
}

/** One Linear read on request: counts and states only, never titles or the key. */
export async function refreshLinearCopy(ctx: AutopilotContext, options: { dryRun: boolean }, deps: AutopilotDeps) {
  const result = await refreshLinear(ctx.root, await readLinearSettings(ctx, deps), linearToolsOf(deps), options);
  if (!result.ok) throw new LinearReadFailed(result);
  return { dryRun: options.dryRun, saved: result.saved, ...result.summary, ...(result.note ? { note: result.note } : {}) };
}
