import { parseArgs } from "node:util";
import {
  admission, afterOffWork, buildQueue, buildReviewInbox, freshnessOf, inActiveHours, inFlight, maxAutoSlots, pickToday,
  planManual, planTick, reclaim, renderToday, runnerAlive, selectCandidates,
  type AutopilotConfig, type AutopilotState, type Queue, type QueueItem, type Reservation, type TickResult,
} from "../../shared/autopilot";
import type { Project } from "../../shared/contracts";
import { errorMessage } from "../../shared/lib/errors";
import type { Planning } from "../../shared/planning";
import { seoulDate } from "../../shared/planning";
import { CliError } from "./outcome";
import {
  execute, outerPrompt, spillLongInput, startExecutor, workflowInput,
} from "./autopilot-execute";
import {
  connectLinear, disconnectLinear, linearRefreshHook, refreshLinearCommand, strictRecheck,
  type Recheck,
} from "./autopilot-linear";
import {
  automatedEnv, defaultDeps, loadSources, probeOf, runTokenEnv, storeOf,
  type AutopilotContext, type AutopilotDeps, type CommandResult, type CommandScope, type ModelRun, type PlanningRefresh,
} from "./autopilot-shared";

export {
  connectLinear, defaultDeps, disconnectLinear, execute, linearRefreshHook, outerPrompt,
  refreshLinearCommand, runTokenEnv, spillLongInput, workflowInput,
};
export type {
  AutopilotContext, AutopilotDeps, CommandResult, CommandScope, ModelRun, PlanningRefresh, Recheck,
};

const summary = (queue: Queue) => ({
  review: queue.review.length, active: queue.active.length, candidates: queue.candidates.length, occupancy: queue.occupancy,
});
const itemView = (item: QueueItem) => ({
  key: item.key, kind: item.kind, title: item.title, ...(item.url ? { url: item.url } : {}),
  ...(item.identifier ? { identifier: item.identifier } : {}), ...(item.projectId ? { projectId: item.projectId } : {}),
  ...(item.stateName ? { stateName: item.stateName } : {}),
  dueDate: item.dueDate ?? null, score: item.score, reasons: item.reasons,
});
const reservationView = (r: Reservation, now: Date, deps: AutopilotDeps) => ({
  id: r.id, key: r.key, mode: r.mode, status: r.status, ...(r.runId ? { runId: r.runId } : {}),
  ...(r.pid ? { pid: r.pid } : {}), leaseUntil: r.leaseUntil, createdAt: r.createdAt,
  ...(r.startDeadline ? { startDeadline: r.startDeadline } : {}),
  ...(r.finishedAt ? { finishedAt: r.finishedAt } : {}), ...(r.reason ? { reason: r.reason } : {}),
  ...(r.reportPath ? { reportPath: r.reportPath } : {}), ...(r.outcome ? { outcome: r.outcome } : {}),
  ...(r.changes?.length ? { changes: r.changes } : {}),
  ...(inFlight(r) ? { runnerAlive: runnerAlive(r, probeOf(deps)), leaseExpired: Date.parse(r.leaseUntil) <= now.getTime() } : {}),
});

/** `reels autopilot status`: read-only. Reclaim is previewed in memory, never written. */
export async function status(ctx: AutopilotContext, deps: AutopilotDeps): Promise<unknown> {
  const now = deps.now();
  const store = storeOf(ctx, deps);
  const config = await store.readConfig().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 설정을 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); });
  const state = await store.readState().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 상태를 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); });
  const { planning, projects } = await loadSources(ctx.root);
  const preview = reclaim(state, now, probeOf(deps));
  const queue = buildQueue({ planning, projects, ledger: preview.state.reservations, now, config });
  const running = preview.state.reservations.filter(inFlight).length;
  const lock = await store.peekLock();
  const limit = Math.min(config.maxSlots, maxAutoSlots);
  const { eligible, skipped } = selectCandidates(queue, preview.state.reservations);
  return {
    enabled: config.enabled, paused: state.paused, lastTick: state.lastTick,
    config: { intervalMinutes: config.intervalMinutes, activeHours: config.activeHours, offWorkAt: config.offWorkAt, maxSlots: limit, staleAfterMinutes: config.staleAfterMinutes },
    freshness: queue.freshness,
    occupancy: queue.occupancy,
    autoSlots: queue.freshness.ok ? admission({ occupancy: queue.occupancy, runningReservations: running, mode: "auto", maxSlots: limit, candidates: eligible.length }) : 0,
    runningReservations: running,
    ...(preview.leaseExpiredAlive.length ? { leaseExpiredAlive: preview.leaseExpiredAlive } : {}),
    ...(lock ? { lock: { pid: lock.pid, alive: lock.alive, ageSeconds: lock.ageMs === null ? null : Math.round(lock.ageMs / 1000) } } : {}),
    reservations: state.reservations.filter(r => r.status !== "done").map(r => reservationView(r, now, deps)),
    queue: { review: queue.review.map(itemView), active: queue.active.map(itemView), candidates: queue.candidates.map(itemView), skippedCandidates: skipped },
    order: { previous: state.previousOrder?.items.map(({ key, score }) => ({ key, score })) ?? null, current: state.order?.items.map(({ key, score }) => ({ key, score })) ?? null },
    today: pickToday(queue),
  };
}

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

/** `reels autopilot run --manual <key>...`: no slot limit, only the items named. */
export async function runManual(ctx: AutopilotContext, refs: string[], deps: AutopilotDeps): Promise<unknown> {
  if (ctx.env[automatedEnv] === "1")
    throw new CliError("USAGE", `${automatedEnv}=1인 자동 경로는 수동 실행으로 시작할 수 없어요.`, { retry: "no" });
  if (!refs.length) throw new CliError("USAGE", "--manual에는 항목 key가 하나 이상 필요해요.");
  const now = deps.now();
  const store = storeOf(ctx, deps);
  const config = await store.readConfig().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 설정을 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); });
  const sources = await loadSources(ctx.root);
  const locked = await store.withLock(async () => {
    const state = await store.readState();
    const queue = buildQueue({ ...sources, ledger: reclaim(state, now, probeOf(deps)).state.reservations, now, config });
    const plan = planManual({ state, queue, refs, config, now, probe: probeOf(deps), newId: deps.newId });
    // One executor per run of at most three items (the registered Workflow's limit); each run has its own id and token.
    const started: { runId: string; keys: string[]; pid?: number; failure?: string }[] = [];
    let current = plan.state;
    for (const run of plan.runs) {
      const result = await startExecutor(store, deps, current, { runId: run.runId, token: run.token }, now);
      current = result.state;
      started.push({ runId: run.runId, keys: run.reservations.map(r => r.key), ...(result.pid ? { pid: result.pid } : {}), ...(result.failure ? { failure: result.failure } : {}) });
    }
    return { plan, started };
  }, 10_000);
  if (locked.busy) throw new CliError("AUTOPILOT_BUSY", "다른 tick 또는 실행이 상태를 쓰고 있어요. 잠시 뒤 다시 실행하세요.");
  const { plan, started } = locked.value;
  if (!plan.admitted.length)
    throw new CliError("INVALID_INPUT", `시작할 항목이 없어요: ${plan.rejected.map(r => `${r.ref} (${r.reason})`).join(", ")}`, { next: ["reels autopilot status"] });
  const launched = started.filter(run => !run.failure);
  if (!launched.length) throw new CliError("INTERNAL", `실행기를 시작하지 못했어요: ${started[0].failure}`, { retry: "no", writeOutcome: "not_applied" });
  const failedKeys = started.filter(run => run.failure).flatMap(run => run.keys);
  return {
    mode: "manual", runId: launched[0].runId, pid: launched[0].pid, modelCalls: launched.reduce((sum, run) => sum + run.keys.length, 0),
    admitted: plan.admitted.filter(r => !failedKeys.includes(r.key)).map(r => ({ id: r.id, key: r.key })), rejected: plan.rejected,
    runs: started.map(run => ({ runId: run.runId, keys: run.keys, ...(run.pid ? { pid: run.pid } : {}), ...(run.failure ? { failure: run.failure } : {}) })),
    ...(freshnessOf(sources.planning, now, config).ok ? {} : { freshness: freshnessOf(sources.planning, now, config) }),
  };
}

/** `reels autopilot today`: the one item for after work, also written to today.md. */
export async function today(ctx: AutopilotContext, deps: AutopilotDeps): Promise<unknown> {
  const now = deps.now();
  const store = storeOf(ctx, deps);
  const config = await store.readConfig().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 설정을 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); });
  const state = await store.readState().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 상태를 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); });
  const sources = await loadSources(ctx.root);
  const queue = buildQueue({ ...sources, ledger: reclaim(state, now, probeOf(deps)).state.reservations, now, config });
  const pick = pickToday(queue);
  const text = renderToday(seoulDate(now), pick, queue);
  const locked = await store.withLock(() => store.writeToday(text), 10_000);
  if (locked.busy) throw new CliError("AUTOPILOT_BUSY", "today.md를 쓰는 동안 다른 실행이 잠금을 잡고 있어요.");
  return { date: seoulDate(now), today: pick, freshness: queue.freshness, queue: summary(queue), path: store.todayPath };
}

/**
 * `reels autopilot inbox`: every review item with its sources, read-only like `status`. No lock, no file write,
 * no Linear API, model or Keychain call; reclaim is previewed in memory only. `today()` is not used because it writes.
 */
export async function inbox(ctx: AutopilotContext, deps: AutopilotDeps): Promise<unknown> {
  const now = deps.now();
  const store = storeOf(ctx, deps);
  const config = await store.readConfig().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 설정을 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); });
  const state = await store.readState().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 상태를 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); });
  const { planning, projects } = await loadSources(ctx.root);
  const preview = reclaim(state, now, probeOf(deps));
  return buildReviewInbox({
    planning, projects, ledger: preview.state.reservations, now, config,
    preview: { reclaimed: preview.reclaimed, leaseExpiredAlive: preview.leaseExpiredAlive },
  });
}

async function mutateState(ctx: AutopilotContext, deps: AutopilotDeps, change: (state: AutopilotState, now: Date) => { state: AutopilotState; value: unknown }): Promise<unknown> {
  const store = storeOf(ctx, deps);
  const locked = await store.withLock(async () => {
    const next = change(await store.readState().catch(error => { throw new CliError("STORE_UNREADABLE", `autopilot 상태를 읽지 못했어요: ${errorMessage(error)}`, { retry: "no" }); }), deps.now());
    await store.writeState(next.state);
    return next.value;
  }, 10_000);
  if (locked.busy) throw new CliError("AUTOPILOT_BUSY", "다른 tick 또는 실행이 상태를 쓰고 있어요. 잠시 뒤 다시 실행하세요.");
  return locked.value;
}

export const resolveKey = (ctx: AutopilotContext, key: string, deps: AutopilotDeps) => mutateState(ctx, deps, (state, now) => {
  const hit = state.reservations.filter(r => r.status === "awaiting_review" && r.key === key);
  if (!hit.length)
    throw new CliError("INVALID_INPUT", `리뷰 대기 예약이 없는 key예요: ${key}. Linear/Dashboard의 리뷰는 그쪽 상태를 바꿔 닫으세요.`, { next: ["reels autopilot status"] });
  return {
    state: { ...state, reservations: state.reservations.map(r => (hit.includes(r) ? { ...r, status: "done" as const, finishedAt: now.toISOString(), reason: "resolved" } : r)) },
    value: { key, resolved: hit.length },
  };
});
export const pause = (ctx: AutopilotContext, reason: string, deps: AutopilotDeps) => mutateState(ctx, deps, (state, now) => ({
  state: { ...state, paused: { at: now.toISOString(), reason } }, value: { paused: true, reason },
}));
export const resume = (ctx: AutopilotContext, deps: AutopilotDeps) => mutateState(ctx, deps, state => ({
  state: { ...state, paused: null }, value: { paused: false, wasPaused: state.paused },
}));

export const autopilotUsage = "reels autopilot <status|inbox|tick|run|today|resolve|pause|resume|refresh-linear|connect-linear|disconnect-linear|execute> [options]";
export const autopilotHelp = `Usage: ${autopilotUsage}
After-work autopilot: Linear/Dashboard queue, at most 3 automatic reservations, one item for after work.
  status                          Queue, occupancy, automatic slots, freshness, pause and last tick. Read-only.
  inbox                           Every review item in queue order: what holds it, where it closes, what resolve leaves. Read-only.
  tick [--dry-run] [--refresh-only] [--now <iso>]
                                  The automatic path a scheduler runs. --dry-run changes nothing and starts nothing.
                                  --refresh-only renews the Linear copy and today.md only, at any hour; it never reserves work.
  run --manual <key>...           Start named items now. Ignores the slot limit; refused when REELS_AUTOPILOT_AUTOMATED=1.
  today                           Print the one item to look at and write <profile>/autopilot/today.md.
  resolve <key>                   Close an awaiting_review reservation.
  pause [--reason <text>]         Stop automatic ticks from starting work.
  resume                          Allow them again (also after a limit pause).
  refresh-linear [--dry-run]      Model-free Linear read (Keychain key): counts and states only. Saves the copy unless --dry-run.
  connect-linear                  Terminal only. Stores the Linear API key in the Keychain; macOS asks for it, never an argument.
  disconnect-linear               Deletes that Keychain item only.
  execute --run <id>              Internal: the executor a tick or manual run starts.
Works without the app. REELS_USER_DATA selects the profile. Never prints credentials.
Example: reels autopilot tick --dry-run`;
const subcommands = ["status", "inbox", "tick", "run", "today", "resolve", "pause", "resume", "refresh-linear", "connect-linear", "disconnect-linear", "execute"] as const;
const optionsFor = {
  status: {}, inbox: {}, today: {}, resume: {}, resolve: {}, "connect-linear": {}, "disconnect-linear": {},
  "refresh-linear": { "dry-run": { type: "boolean" } },
  tick: { "dry-run": { type: "boolean" }, "refresh-only": { type: "boolean" }, now: { type: "string" } },
  run: { manual: { type: "boolean" } },
  pause: { reason: { type: "string" } },
  execute: { run: { type: "string" } },
} as const;
export const autopilotWords = () => [...subcommands, "--dry-run", "--refresh-only", "--now", "--manual", "--reason", "--run", "--help"];
export const autopilotValueWords = () => ["--now", "--reason", "--run"];

function parse<T extends keyof typeof optionsFor>(name: T, args: string[]) {
  try {
    const { values, positionals } = parseArgs({ args, options: optionsFor[name] as never, allowPositionals: true, strict: true });
    return { values: values as Record<string, string | boolean | undefined>, positionals };
  } catch (error) {
    throw new CliError("USAGE", errorMessage(error).split(/\n|\. /)[0], { usage: autopilotUsage });
  }
}

export async function autopilotCommand(args: string[], ctx: AutopilotContext, scope: CommandScope, deps: AutopilotDeps = defaultDeps(ctx)): Promise<CommandResult> {
  const [name, ...rest] = args;
  if (name === undefined || name === "--help" || name === "-h" || rest.includes("--help")) return { data: { help: autopilotHelp } };
  if (!(subcommands as readonly string[]).includes(name))
    throw new CliError("USAGE", `Unknown autopilot command: ${name}`, { usage: autopilotUsage, didYouMean: [...subcommands] });
  const command = name as (typeof subcommands)[number];
  const { values, positionals } = parse(command, rest);
  const none = () => { if (positionals.length) throw new CliError("USAGE", `${command} takes no arguments.`, { usage: autopilotUsage }); };
  scope.readOnly = command === "status" || command === "inbox" || ((command === "tick" || command === "refresh-linear") && values["dry-run"] === true);
  switch (command) {
    case "status": none(); return { data: await status(ctx, deps) };
    case "inbox": none(); return { data: await inbox(ctx, deps) };
    case "tick": {
      none();
      const given = values.now as string | undefined;
      if (given !== undefined && !Number.isFinite(Date.parse(given))) throw new CliError("USAGE", "--now must be an ISO date-time.", { usage: autopilotUsage });
      const refreshOnly = values["refresh-only"] === true;
      // A refresh-only tick reserves nothing, so running it again is harmless.
      scope.inFlight = refreshOnly
        ? { retry: "safe", writeOutcome: "unknown", next: ["reels autopilot status"] }
        : { retry: "inspect_first", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await tick(ctx, { dryRun: values["dry-run"] === true, refreshOnly, ...(given ? { now: new Date(given) } : {}) }, deps) };
    }
    case "run":
      if (values.manual !== true) throw new CliError("USAGE", "run은 --manual만 지원해요. 자동 실행은 tick이 시작해요.", { usage: autopilotUsage });
      scope.inFlight = { retry: "inspect_first", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await runManual(ctx, positionals, deps) };
    case "today": none(); return { data: await today(ctx, deps) };
    case "resolve":
      if (positionals.length !== 1) throw new CliError("USAGE", "resolve needs exactly one key.", { usage: autopilotUsage });
      return { data: await resolveKey(ctx, positionals[0], deps) };
    case "pause": none(); return { data: await pause(ctx, (values.reason as string | undefined) ?? "manual", deps) };
    case "resume": none(); return { data: await resume(ctx, deps) };
    case "refresh-linear":
      none();
      scope.inFlight = { retry: "safe", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await refreshLinearCommand(ctx, { dryRun: values["dry-run"] === true }, deps) };
    case "connect-linear": none(); return { data: await connectLinear(ctx, deps) };
    case "disconnect-linear": none(); return { data: await disconnectLinear(deps) };
    case "execute": {
      none();
      const run = values.run as string | undefined;
      if (!run || !/^[A-Za-z0-9_-]+$/.test(run)) throw new CliError("USAGE", "execute needs --run <id>.", { usage: autopilotUsage });
      scope.inFlight = { retry: "no", writeOutcome: "unknown", next: ["reels autopilot status"] };
      return { data: await execute(ctx, run, deps) };
    }
  }
}
