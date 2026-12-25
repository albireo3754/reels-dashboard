import {
  admission, buildQueue, buildReviewInbox, freshnessOf, inFlight, maxAutoSlots, pickToday,
  planManual, reclaim, renderToday, runnerAlive, selectCandidates,
  type AutopilotState, type Queue, type QueueItem, type Reservation,
} from "../../../domain/autopilot/autopilot";
import { errorMessage } from "../../../shared/lib/errors";
import { seoulDate } from "../../../domain/planning/planning";
import { CliError } from "../outcome";
import { startExecutor } from "../autopilot-execute";
import {
  automatedEnv, loadSources, probeOf, storeOf,
  type AutopilotContext, type AutopilotDeps,
} from "../autopilot-shared";

export const summary = (queue: Queue) => ({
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
