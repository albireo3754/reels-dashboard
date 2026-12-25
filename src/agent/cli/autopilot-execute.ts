import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildQueue, findItem, inFlight, interpretRun, maxAutoSlots,
  type AutopilotConfig, type AutopilotState, type QueueItem, type Reservation, type RunOutput,
} from "../../domain/autopilot/autopilot";
import { errorMessage } from "../../shared/lib/errors";
import type { AutopilotStore } from "../../backend/autopilot/autopilot-store";
import { CliError } from "./outcome";
import { strictRecheck, type Recheck } from "./autopilot-linear";
import { loadSources, lockWaitMs, runTokenEnv, storeOf, type AutopilotContext, type AutopilotDeps } from "./autopilot-shared";

const descriptionLimit = 8000;
/** The Workflow args travel inside the outer prompt. Past this size, long descriptions go to run files the workers Read. */
const argsInlineLimit = 12_000;
const descriptionInlineLimit = 1500;

/**
 * Reservations are saved as `starting` first, so a slot is held while the executor is being spawned. Only
 * after the spawn succeeded are they `running` with a pid and its start time; a failed spawn is `failed`.
 */
export async function startExecutor(
  store: AutopilotStore, deps: AutopilotDeps, state: AutopilotState, run: { runId: string; token: string }, now: Date,
): Promise<{ state: AutopilotState; pid?: number; failure?: string }> {
  await store.writeState(state);
  const mine = (r: Reservation) => r.runId === run.runId && r.status === "starting";
  try {
    const dir = store.runDir(run.runId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const { pid } = await deps.launch({ runId: run.runId, logPath: path.join(dir, "execute.log"), token: run.token });
    const startedAt = deps.processStart(pid);
    const next: AutopilotState = { ...state, reservations: state.reservations.map(r => (mine(r)
      ? { ...r, status: "running" as const, pid, ...(startedAt ? { processStartedAt: startedAt } : {}) } : r)) };
    await store.writeState(next);
    return { state: next, pid };
  } catch (error) {
    const next: AutopilotState = { ...state, reservations: state.reservations.map(r => (mine(r)
      ? { ...r, status: "failed" as const, finishedAt: now.toISOString(), reason: `spawn_failed: ${errorMessage(error).slice(0, 200)}` } : r)) };
    await store.writeState(next);
    return { state: next, failure: errorMessage(error) };
  }
}

/**
 * The prompt the executor sends to `claude -p`. The Workflow args are in the prompt itself as one JSON line,
 * because the model is allowed no other tool in this step and could not read a file. Long descriptions are
 * moved to run files beforehand (see {@link spillLongInput}) and named by path in the args.
 */
export const outerPrompt = (args: unknown) => `afterwork-autopilot 등록 workflow를 Workflow 도구로 정확히 한 번 호출한다.
- name: afterwork-autopilot
- args: 아래 <args-json> 줄의 JSON 객체를 한 글자도 바꾸지 말고, 문자열이 아닌 객체 그대로 넘긴다. 파일을 읽을 필요가 없다.
<args-json>
${JSON.stringify(args)}
</args-json>
Workflow 도구 한 번 외에는 어떤 도구도 쓰지 않고 재시도하지 않는다. 입력 원문을 읽고 작업하는 일은 workflow 안의 에이전트가 한다.
workflow가 반환한 JSON 객체 하나만 마지막 출력으로 그대로 쓴다.
workflow가 없거나 실패하면 {"passed":false,"reason":"<짧은 이유>"} 만 출력한다.`;

/**
 * What the worker starts from, never the title alone. Linear text is the description as of this run
 * (cut at 8,000 characters with `descriptionTruncated` and the source URL). A Dashboard project hands over
 * its next action, notes and resource paths, and the worker rereads the project with `reels get-project`.
 */
export function workflowInput(item: QueueItem) {
  const description = item.description?.trim();
  const truncated = description !== undefined && description.length > descriptionLimit;
  const linear = item.identifier || description
    ? {
      ...(item.identifier ? { identifier: item.identifier } : {}), ...(item.stateName ? { stateName: item.stateName } : {}),
      ...(item.url ? { sourceUrl: item.url } : {}),
      ...(description ? { description: truncated ? description.slice(0, descriptionLimit) : description } : {}),
      ...(truncated ? { descriptionTruncated: true } : {}),
    }
    : undefined;
  const projectId = item.projectId ?? (item.source === "dashboard" ? item.key : undefined);
  const project = item.stage && projectId
    ? {
      id: projectId, stage: item.stage, nextAction: item.nextAction ?? "",
      ...(item.localNotes ? { localNotes: item.localNotes } : {}), ...(item.resources?.length ? { resources: item.resources } : {}),
      reread: `reels get-project --project-id ${projectId}`,
    }
    : undefined;
  return { ...(linear ? { linear } : {}), ...(project ? { project } : {}) };
}

const safeName = (key: string) => key.replace(/[^A-Za-z0-9_-]/g, "_");
/**
 * Keeps the Workflow args small. When the args would exceed {@link argsInlineLimit}, each description longer than
 * {@link descriptionInlineLimit} is written in full to `<runDir>/input-<key>.md` (0600) and the args carry a short
 * preview plus `descriptionPath`, which the worker reads first (its prompt allows that Read).
 */
export async function spillLongInput<T extends { key: string; input: { linear?: { description?: string; descriptionPath?: string } } }>(items: T[], dir: string, rest: Record<string, unknown>): Promise<T[]> {
  if (JSON.stringify({ ...rest, items }).length <= argsInlineLimit) return items;
  const spilled: T[] = [];
  for (const item of items) {
    const description = item.input.linear?.description;
    if (!description || description.length <= descriptionInlineLimit) { spilled.push(item); continue; }
    const file = path.join(dir, `input-${safeName(item.key)}.md`);
    await writeFile(file, description + "\n", { mode: 0o600 });
    spilled.push({ ...item, input: { ...item.input, linear: { ...item.input.linear, description: `${description.slice(0, 500)}…`, descriptionPath: file } } });
  }
  return spilled;
}

/** Files the executor itself writes into a run folder; a worker report can never be one of them. */
const executorFile = /^(args\.json|recheck\.json|execute\.log|input-.*)$/;
/**
 * The coordinating model only relays the workflow's JSON, so a passing verdict must point at a report the worker
 * actually wrote: a non-empty regular file in this run's fresh folder that is not one of the executor's own files.
 */
async function requireReports(result: ReturnType<typeof interpretRun>): Promise<ReturnType<typeof interpretRun>> {
  const verdicts = await Promise.all(result.verdicts.map(async v => {
    if (v.status !== "awaiting_review") return v;
    const report = v.reportPath ?? "";
    const real = !executorFile.test(path.basename(report))
      && await stat(report).then(info => info.isFile() && info.size > 0, () => false);
    return real ? v : { key: v.key, status: "failed" as const, reason: "report_missing" };
  }));
  return { ...result, verdicts };
}

const executorArgs = (config: AutopilotConfig, runDir: string) => [
  ...config.executor.args,
  "--permission-mode", config.execution.permissionMode,
  ...(config.execution.allowedTools.length ? ["--allowedTools", config.execution.allowedTools.join(",")] : []),
  // The reports live in the profile folder, outside the content project the worker runs in.
  "--add-dir", runDir,
];

/**
 * `reels autopilot execute --run <id>`: internal. Presents the run token, rechecks, calls the workflow once
 * and settles the reservations. A run whose reservations were reclaimed or never existed does nothing.
 */
export async function execute(ctx: AutopilotContext, runId: string, deps: AutopilotDeps): Promise<unknown> {
  const store = storeOf(ctx, deps);
  const config = await store.readConfig();
  let sources = await loadSources(ctx.root);
  const now = deps.now();
  const token = ctx.env[runTokenEnv];
  const workdir = config.execution.workdir;
  const workdirOk = workdir ? await stat(workdir).then(info => info.isDirectory(), () => false) : false;
  // Strict recheck, before the lock so a slow request never holds it: ask the Linear API again (no model) and use
  // that answer, not the cached copy, to count what waits for the user. Automatic runs are removed when it fails
  // or the queue is full; manual runs never are, but the outcome of the lookup is written down.
  const peek = token ? (await store.readState()).reservations.filter(r => r.runId === runId && r.token === token && inFlight(r)) : [];
  const runMode = peek[0]?.mode;
  let recheck: Recheck | undefined;
  if (peek.length) {
    const strict = await strictRecheck(ctx, deps, config);
    if (strict) {
      recheck = strict.result;
      if (strict.sources) sources = strict.sources;
    }
  }
  // Last check before any model call. A reservation that no longer fits is removed, not failed.
  const prepared = await store.withLock(async () => {
    const state = await store.readState();
    const mine = token ? state.reservations.filter(r => r.runId === runId && r.token === token && inFlight(r)) : [];
    if (!mine.length) return { items: [] as QueueItem[], mine, removed: [] as { key: string; reason: string }[], notMine: token ? "reservation_missing" : "token_missing", occupancy: undefined as number | undefined };
    const queue = buildQueue({ ...sources, ledger: state.reservations, now, config });
    const limit = Math.min(config.maxSlots, maxAutoSlots);
    const removed: { key: string; reason: string }[] = [];
    const keep: Reservation[] = [];
    for (const r of mine) {
      const reason = r.mode === "auto" && !config.enabled ? "disabled"
        : r.mode === "auto" && state.paused ? "paused"
        : r.mode === "auto" && recheck && !recheck.ok ? "linear_unavailable_at_start"
        : r.mode === "auto" && queue.occupancy >= limit ? "queue_full_at_start"
        : !findItem(queue, r.key) ? "item_gone"
        : !workdirOk ? "workdir_missing" : null;
      if (reason) removed.push({ key: r.key, reason }); else keep.push(r);
    }
    const dropped = new Set(mine.filter(r => !keep.includes(r)).map(r => r.id));
    const startedAt = deps.processStart(process.pid);
    const reservations = state.reservations.filter(r => !dropped.has(r.id)).map((r): Reservation => (keep.includes(r)
      ? { ...r, status: "running", pid: process.pid, ...(startedAt ? { processStartedAt: startedAt } : {}) } : r));
    // Without a working folder nothing can run and nothing would change on a retry: stop automatic ticks and say why.
    const missing = removed.some(item => item.reason === "workdir_missing");
    await store.writeState({
      ...state, reservations,
      paused: missing && !state.paused ? { at: now.toISOString(), reason: "workdir_missing: user-data autopilot/config.json의 execution.workdir에 콘텐츠 프로젝트 절대 경로를 설정한 뒤 `reels autopilot resume`" } : state.paused,
    });
    return { items: keep.map(r => findItem(queue, r.key)!), mine: keep, removed, notMine: undefined, occupancy: queue.occupancy };
  }, lockWaitMs);
  if (prepared.busy) throw new CliError("AUTOPILOT_BUSY", "상태 잠금을 얻지 못해 실행하지 않았어요.");
  const { items, mine, removed, notMine, occupancy } = prepared.value;
  const dir = store.runDir(runId);
  if (runMode) {
    // Kept for every run that had reservations, also when nothing started: why a start was or was not allowed.
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(dir, "recheck.json"), JSON.stringify({
      at: now.toISOString(), mode: runMode, ...(recheck ? { lookup: recheck } : { lookup: "not_available" }),
      ...(occupancy !== undefined ? { occupancy } : {}), enforced: runMode === "auto",
    }, null, 2) + "\n", { mode: 0o600 });
  }
  if (!mine.length) return { runId, started: false, removed, modelCalls: 0, ...(recheck ? { recheck } : {}), ...(notMine ? { reason: notMine } : {}) };

  await mkdir(dir, { recursive: true, mode: 0o700 });
  const argsPath = path.join(dir, "args.json");
  const workflowItems = items.map(item => ({
    key: item.key, title: item.title, ...(item.url ? { url: item.url } : {}), kind: item.kind,
    ...(item.stage ? { stage: item.stage } : {}), ...(item.nextAction ? { nextAction: item.nextAction } : {}), reasons: item.reasons,
    input: workflowInput(item),
  }));
  const header = { runId, runDir: dir };
  const workflowArgs = { ...header, items: await spillLongInput(workflowItems, dir, header) };
  await writeFile(argsPath, JSON.stringify(workflowArgs, null, 2) + "\n", { mode: 0o600 });
  const output = await deps.runModel({
    command: config.executor.command, args: executorArgs(config, dir), input: outerPrompt(workflowArgs), cwd: workdir!,
    timeoutMs: config.executor.timeoutMinutes * 60_000, env: ctx.env,
  }).catch((error): RunOutput => ({ code: null, stdout: "", stderr: "", error: errorMessage(error) }));
  const verdict = await requireReports(interpretRun(output, mine, dir));

  const settled = await store.withLock(async () => {
    const state = await store.readState();
    const at = deps.now().toISOString();
    const reservations = state.reservations.map((r): Reservation => {
      const v = r.runId === runId && r.token === token && r.status === "running" ? verdict.verdicts.find(item => item.key === r.key) : undefined;
      if (!v) return r;
      return v.status === "awaiting_review"
        ? {
          ...r, status: "awaiting_review", finishedAt: at, ...(v.reportPath ? { reportPath: v.reportPath } : {}), ...(v.reason ? { reason: v.reason } : {}),
          ...(v.outcome ? { outcome: v.outcome } : {}), ...(v.changes ? { changes: v.changes } : {}),
        }
        : { ...r, status: "failed", finishedAt: at, reason: v.reason ?? "failed" };
    });
    // A limit or incomplete run stops automatic restarts until `reels autopilot resume`.
    await store.writeState({ ...state, reservations, paused: verdict.pause ? { at, reason: verdict.pause } : state.paused });
  }, lockWaitMs);
  if (settled.busy) throw new CliError("AUTOPILOT_BUSY", "결과를 기록하지 못했어요. 실행기가 끝났으므로 다음 tick이 pid 사망을 확인하고 회수해요.", { retry: "no" });
  return {
    runId, started: true, modelCalls: items.length, removed, passed: verdict.detail === "passed",
    ...(recheck ? { recheck } : {}),
    ...(verdict.pause ? { paused: verdict.pause } : {}), verdicts: verdict.verdicts,
  };
}
