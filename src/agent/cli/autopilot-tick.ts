import {
  afterOffWork, buildQueue, freshnessOf, inActiveHours, pickToday,
  planTick, reclaim, renderToday,
  type AutopilotConfig, type AutopilotState, type TickResult,
} from "../../domain/autopilot/autopilot";
import type { Project } from "../../domain/content/project";
import { errorMessage } from "../../shared/lib/errors";
import type { Planning } from "../../domain/planning/planning";
import { seoulDate } from "../../domain/planning/planning";
import { summary } from "./offline/autopilot-commands";
import { startExecutor } from "./autopilot-execute";
import { linearRefreshHook, strictRecheck, type Recheck } from "./autopilot-linear";
import {
  loadSources, probeOf, storeOf,
  type AutopilotContext, type AutopilotDeps, type PlanningRefresh,
} from "./autopilot-shared";

export interface TickOptions {
  dryRun: boolean;
  /**
   * The model-free half of the tick for a trigger that runs around the clock: renew the Linear copy and today.md,
   * never reserve or start work. Only an explicit disable or pause stops it; activeHours does not.
   */
  refreshOnly?: boolean;
  now?: Date;
}

/** `reels autopilot tick`: the automatic path. Cheap checks first; the model is only reached by `launch`. */
export async function tick(ctx: AutopilotContext, options: TickOptions, deps: AutopilotDeps): Promise<Record<string, unknown>> {
  const now = options.now ?? deps.now();
  const clock = () => now;
  const store = storeOf(ctx, deps, clock);
  const { dryRun, refreshOnly = false } = options;
  let refreshInfo: Record<string, unknown> | undefined;
  // True only when this tick read Linear and it answered: only then is an earlier Linear failure known to be past.
  let linearChecked = false;
  const out = (result: TickResult, reason: string, extra: Record<string, unknown> = {}) => ({
    result, reason, dryRun, modelCalls: 0, admitted: 0, admittedKeys: [] as string[], ...(refreshInfo ? { refresh: refreshInfo } : {}), ...extra,
  });
  // Best effort and only for real ticks: the reason is kept so `status` can show why nothing ran.
  const record = async (result: TickResult, reason: string) => {
    if (dryRun) return;
    await store.withLock(async () => {
      const state = await store.readState();
      await store.writeState({ ...state, lastTick: { at: now.toISOString(), ...(state.lastTick?.fingerprint ? { fingerprint: state.lastTick.fingerprint } : {}), result, reason } });
    }).catch(() => {});
  };
  const skip = async (result: TickResult, reason: string, extra: Record<string, unknown> = {}) => {
    await record(result, reason);
    return out(result, reason, extra);
  };
  let config: AutopilotConfig;
  try { config = await store.readConfig(); } catch (error) {
    return out("state_unreadable", `autopilot 설정을 읽지 못했어요: ${errorMessage(error)}`);
  }
  let state: AutopilotState;
  try { state = await store.readState(); } catch (error) {
    return out("state_unreadable", `autopilot 상태를 읽지 못했어요: ${errorMessage(error)}`);
  }
  const gate: [TickResult, string] | null = !config.enabled ? ["disabled", "config.enabled가 false예요."]
    : state.paused ? ["paused", `일시정지 중: ${state.paused.reason} (reels autopilot resume으로 재개)`]
    : !inActiveHours(config, now) ? ["outside_hours", `활성 시간(${config.activeHours.from}~${config.activeHours.to} KST) 밖이에요.`]
    : null;
  // activeHours only decides when work may start; the model-free refresh ignores it.
  const refreshGate = gate && gate[0] !== "outside_hours" ? gate : null;
  let today: Record<string, unknown> | undefined;
  const refreshToday = !dryRun && afterOffWork(config, now) && state.todayDate !== seoulDate(now);
  // Runs outside the lock: a slow network call must not hold it. The planning store's revision check guards its write.
  const refreshHook = deps.refreshPlanning ?? (deps.linear ? linearRefreshHook(ctx, deps) : undefined);
  // Linear reads use no model: keep the copy current overnight while dispatch stays inside activeHours.
  // An explicit disable/pause still stops the automatic tick, including its refresh.
  if (!refreshGate && !dryRun && refreshHook) {
    const refreshed = await refreshHook({ now, staleAfterMinutes: config.staleAfterMinutes })
      .catch((error): PlanningRefresh => ({ ok: false, reason: "refresh_error", detail: errorMessage(error) }));
    if (!refreshed.ok)
      return skip("freshness", `Linear 갱신에 실패해 자동 실행을 시작하지 않았어요: ${refreshed.reason}${refreshed.detail ? ` (${refreshed.detail})` : ""}`, { refresh: refreshed });
    if (refreshed.refreshed) refreshInfo = { refreshed: true, ...refreshed.summary };
    linearChecked = refreshed.checked ?? refreshed.refreshed;
  }
  // A refresh-only tick ends here unless today.md is due: it never reads the queue for work.
  const refreshed = async (extra: Record<string, unknown> = {}) => {
    const reason = dryRun ? "갱신 전용 tick이에요. dry-run이라 Linear·today.md도 갱신하지 않았어요." : "갱신 전용 tick이라 작업을 예약하지 않았어요.";
    // The work tick's last decision stays in lastTick. A freshness failure is replaced only when this tick read Linear
    // and it answered: a young copy is not read, so a failure such as linear_auth_invalid from the work tick's
    // recheck stays on the card until Linear is actually read again.
    if (!dryRun && linearChecked) await store.withLock(async () => {
      const current = await store.readState();
      if (current.lastTick?.result !== "freshness") return;
      await store.writeState({ ...current, lastTick: { at: now.toISOString(), ...(current.lastTick.fingerprint ? { fingerprint: current.lastTick.fingerprint } : {}), result: "refresh_only", reason: "Linear 갱신에 성공했어요. 작업 예약은 다음 작업 tick이 정해요." } });
    }).catch(() => {});
    return out("refresh_only", reason, extra);
  };
  if (refreshOnly) {
    if (refreshGate) return skip(refreshGate[0], refreshGate[1]);
    if (!refreshToday) return refreshed();
  }
  // Once the model-free refresh is done, gated ticks only read the queue when today.md is due.
  if (gate && !dryRun && !refreshToday && !refreshOnly) return skip(gate[0], gate[1]);
  let sources: { planning: Planning; projects: Project[] };
  try { sources = await loadSources(ctx.root); } catch (error) {
    return gate && !dryRun && !refreshOnly ? skip(gate[0], gate[1]) : skip("state_unreadable", errorMessage(error));
  }
  if (refreshToday) {
    // After the off-work time, the first tick refreshes today.md; reading only, no model.
    const written = await store.withLock(async () => {
      const queue = buildQueue({ ...sources, ledger: (await store.readState()).reservations, now, config });
      const pick = pickToday(queue);
      await store.writeToday(renderToday(seoulDate(now), pick, queue));
      await store.writeState({ ...(await store.readState()), todayDate: seoulDate(now) });
      return pick;
    }).catch(() => undefined);
    if (written && !written.busy) today = { refreshed: true, path: store.todayPath };
  }
  if (refreshOnly) return refreshed(today ? { today } : {});
  if (gate && !dryRun) return skip(gate[0], gate[1], today ? { today } : {});
  const freshness = freshnessOf(sources.planning, now, config);
  const preview = () => {
    const queue = buildQueue({ ...sources, ledger: reclaim(state, now, probeOf(deps)).state.reservations, now, config });
    return { queue: summary(queue), today: pickToday(queue) };
  };
  if (!freshness.ok)
    return skip("freshness", freshness.detail, { freshness, ...(dryRun ? { ...preview(), ...(gate ? { gate: gate[0] } : {}) } : {}) });

  const plan = (current: AutopilotState, from = sources) => planTick({ state: current, ...from, config, now, probe: probeOf(deps), newId: deps.newId });
  const report = (p: ReturnType<typeof plan>, extra: Record<string, unknown> = {}) => ({
    freshness, occupancy: p.queue.occupancy, autoSlots: p.autoSlots, queue: summary(p.queue), today: pickToday(p.queue),
    ...(p.skipped.length ? { skippedCandidates: p.skipped } : {}), ...(p.reclaimed.length ? { reclaimed: p.reclaimed.length } : {}),
    ...(p.leaseExpiredAlive.length ? { leaseExpiredAlive: p.leaseExpiredAlive } : {}),
    order: { previous: p.state.previousOrder?.items.map(({ key, score }) => ({ key, score })) ?? null, current: p.state.order?.items.map(({ key, score }) => ({ key, score })) ?? null },
    ...extra,
  });

  if (dryRun) {
    const p = plan(state);
    const wouldAdmit = gate ? 0 : p.admitted.length;
    // A dry run reserves nothing, so it never says it did.
    const reason = gate ? gate[1] : p.result === "admitted" ? `예약할 수 있어요 ${wouldAdmit}개. (dry-run이라 예약하지 않았어요.)` : p.reason;
    return out(gate ? gate[0] : p.result, reason, {
      ...report(p), wouldAdmit, wouldAdmitKeys: gate ? [] : p.admitted.map(r => r.key), ...(gate ? { gate: gate[0] } : {}),
    });
  }

  // Only a tick that is about to reserve asks the API again. A full queue or unchanged input ends without a call.
  let recheck: Recheck | undefined;
  let fresh: { planning: Planning; projects: Project[] } | undefined;
  if (deps.linear && plan(state).result === "admitted") {
    const strict = await strictRecheck(ctx, deps, config);
    if (strict && !strict.result.ok)
      return skip("freshness", `예약 직전 Linear 재확인에 실패해 자동 실행을 시작하지 않았어요: ${strict.result.reason}${strict.result.detail ? ` (${strict.result.detail})` : ""}`, { recheck: strict.result });
    recheck = strict?.result;
    fresh = strict?.sources;
  }
  const locked = await store.withLock(async () => {
    const p = plan(await store.readState(), fresh ?? sources);
    let finalState = p.state;
    let result: TickResult = p.result;
    let reason = p.reason;
    if (p.admitted.length) {
      const started = await startExecutor(store, deps, p.state, { runId: p.runId!, token: p.admitted[0].token }, now);
      finalState = started.state;
      if (started.failure) {
        result = "spawn_failed";
        reason = `실행기를 시작하지 못했어요: ${started.failure}`;
      }
    } else await store.writeState(finalState);
    const launched = result === "admitted";
    return out(result, reason, report(p, {
      ...(recheck ? { recheck } : {}),
      admitted: launched ? p.admitted.length : 0, admittedKeys: launched ? p.admitted.map(r => r.key) : [],
      modelCalls: launched ? p.admitted.length : 0, ...(launched ? { runId: p.runId } : {}),
    }));
  });
  if (locked.busy) {
    const held = locked.held;
    // Not written to lastTick: only a lock holder may write state, and this tick does not hold it.
    return out("busy", held
      ? `lock_held_alive: pid ${held.pid}가 ${held.ageMs === null ? "알 수 없는 시간" : `${Math.round(held.ageMs / 1000)}초`} 동안 잠금을 쥐고 있어요. 살아 있는 소유자의 잠금은 시간이 지나도 회수하지 않아요.`
      : "다른 tick 또는 실행이 상태를 쓰고 있어서 아무것도 하지 않았어요.",
      held ? { lockHeld: { pid: held.pid, ageSeconds: held.ageMs === null ? null : Math.round(held.ageMs / 1000) } } : {});
  }
  return locked.value;
}
