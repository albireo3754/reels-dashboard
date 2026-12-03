// The dispatch loop: claim, launch, follow the agent, report the verified result.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import {
  AGENT_ID,
  END_LEVELS,
  UUID,
  type EndLevel,
  type Readiness,
} from "./shared";
import { loadConfig, switchOn, type LoadedConfig } from "./config";
import { detectScreenLock, type LockState } from "./screen-lock";
import { agentEnded, type Launcher, type LaunchSpec } from "./launcher";
import { buildPreamble, buildResultRequest } from "./preamble";
import { buildFinal, readResultFile } from "./result";
import {
  acquireDispatchLock,
  ensurePrivateDir,
  occupiesSlot,
  validTarget,
  writePrivateFile,
  type Final,
  type Ledger,
} from "./ledger";
import {
  ApiError,
  conflictOutcome,
  type ClaimedItem,
  type InstructionApi,
  type StatusBody,
} from "./api";

export interface RunnerOptions {
  /** <user-data>/mobile-bridge */
  root: string;
  api: InstructionApi;
  launcher: Launcher;
  lockState?: () => Promise<LockState>;
  now?: () => number;
  log?: (message: string) => void;
  home?: string;
  /** Wait after an idle agent before asking for the result again (30 s). */
  graceMs?: number;
  /** Pause before the single launcher readiness retry. */
  retryDelayMs?: number;
}

/** The site refused this transition for good; anything else is retried. */
const rejected = (err: unknown) =>
  err instanceof ApiError &&
  (err.status === 400 || err.status === 404 || err.status === 409);

export class InstructionRunner {
  readonly ledgerDir: string;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly lockState: () => Promise<LockState>;
  private readonly graceMs: number;
  private readonly retryDelayMs: number;
  private readiness: Readiness = { ready: false, reason: "disabled" };
  private ticking = false;
  private lockHeld = false;
  private recovered = false;
  private readonly nextPoll = new Map<string, number>();
  private nextCleanup = 0;
  private readonly lockToken = process.pid + ":" + randomUUID();

  constructor(private readonly o: RunnerOptions) {
    this.ledgerDir = path.join(o.root, "instructions");
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => {});
    this.lockState = o.lockState ?? (() => detectScreenLock());
    this.graceMs = o.graceMs ?? 30000;
    this.retryDelayMs = o.retryDelayMs ?? 1000;
  }

  /** Body for POST /api/bridge/heartbeat. */
  heartbeat() {
    return {
      instructions: this.readiness.ready
        ? { ready: true }
        : { ready: false, reason: this.readiness.reason },
    };
  }
  get state(): Readiness {
    return this.readiness;
  }

  private note(id: string, code: string) {
    this.log("instruction " + id + " " + code);
  }
  private iso() {
    return new Date(this.now()).toISOString();
  }
  private entryDir(id: string) {
    return path.join(this.ledgerDir, id);
  }

  private get lockFile() {
    return path.join(this.ledgerDir, ".dispatch.lock");
  }

  private staleTakeover = false;

  private async acquireLock(): Promise<boolean> {
    await ensurePrivateDir(this.ledgerDir);
    let stale = false;
    const ok = await acquireDispatchLock(this.lockFile, this.lockToken, {
      onStaleTakeover: () => (stale = true),
    });
    if (stale && !this.staleTakeover)
      this.log("instruction lock STALE_TAKEOVER");
    this.staleTakeover = stale;
    return ok;
  }

  /** The lock file still carries our token. */
  private async holdsLock() {
    return (
      (await readFile(this.lockFile, "utf8").catch(() => "")) === this.lockToken
    );
  }

  async release() {
    if (!this.lockHeld) return;
    if (await this.holdsLock()) await unlink(this.lockFile).catch(() => {});
    this.lockHeld = false;
  }

  private async save(e: Ledger) {
    await ensurePrivateDir(this.entryDir(e.id));
    await writePrivateFile(
      path.join(this.entryDir(e.id), "state.json"),
      JSON.stringify(e),
    );
  }

  /** Ledger entries; an unreadable entry is returned as null so it still holds a slot. */
  private async entries(): Promise<(Ledger | null)[]> {
    let names: string[];
    try {
      names = await readdir(this.ledgerDir);
    } catch {
      return [];
    }
    const out: (Ledger | null)[] = [];
    for (const name of names.filter((n) => UUID.test(n)).sort()) {
      try {
        const dir = this.entryDir(name);
        const st = await lstat(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) throw new Error();
        const file = path.join(dir, "state.json");
        const fst = await lstat(file);
        if (!fst.isFile() || fst.size > 64 * 1024) throw new Error();
        const e = JSON.parse(await readFile(file, "utf8")) as Ledger;
        if (e?.schemaVersion !== 1 || e.id !== name) throw new Error();
        out.push(e);
      } catch {
        this.note(name, "LEDGER_INVALID");
        out.push(null);
      }
    }
    return out;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const config = await loadConfig(this.o.root, this.o.home);
      if (this.lockHeld && !(await this.holdsLock())) {
        this.lockHeld = false;
        this.log("instruction lock LOCK_LOST");
      }
      if (!this.lockHeld) this.lockHeld = await this.acquireLock();
      if (!this.lockHeld) {
        this.readiness = { ready: false, reason: "busy" };
        return;
      }
      const pending = (await this.entries()).some(
        (e) => !e || !e.finalReported || occupiesSlot(e),
      );
      // With the switch off and nothing in the ledger, the launcher is not touched.
      const launcherUp =
        switchOn(config) || pending ? await this.launcherReady() : false;
      if (!this.recovered && launcherUp) {
        await this.recover();
        this.recovered = true;
      }
      for (const e of await this.entries()) {
        if (!e) continue;
        try {
          await this.advance(e, config, launcherUp);
        } catch {
          this.note(e.id, "ADVANCE_FAILED");
        }
      }
      this.readiness = await this.computeReadiness(config, launcherUp);
      if (this.readiness.ready) await this.claimAndLaunch(this.readiness.slots);
      if (this.now() >= this.nextCleanup) {
        this.nextCleanup = this.now() + 3600_000;
        await this.cleanup(config.retentionDays);
      }
    } finally {
      this.ticking = false;
    }
  }

  private async launcherReady() {
    if (await this.o.launcher.ready().catch(() => false)) return true;
    await new Promise((r) => setTimeout(r, this.retryDelayMs));
    return this.o.launcher.ready().catch(() => false);
  }

  private async computeReadiness(
    config: LoadedConfig,
    launcherUp: boolean,
  ): Promise<Readiness> {
    if (!switchOn(config)) return { ready: false, reason: "disabled" };
    const lock = await this.lockState().catch(() => ({
      locked: true,
      known: false,
    }));
    if (lock.locked) return { ready: false, reason: "locked" };
    if (!launcherUp) return { ready: false, reason: "launcher_down" };
    if (!this.recovered) return { ready: false, reason: "busy" };
    const active = (await this.entries()).filter(occupiesSlot).length;
    const slots = Math.min(2, config.maxActive - active);
    return slots > 0
      ? { ready: true, slots }
      : { ready: false, reason: "busy" };
  }

  /** After a restart, entries without an agent id are never launched again:
   * adopt the one session carrying our label, otherwise fail. */
  private async recover() {
    for (const e of await this.entries()) {
      if (!e || e.final || e.agentId) continue;
      await this.reconcile(e);
    }
  }

  private failDelivery(e: Ledger) {
    return this.finish(e, {
      status: "failed",
      errorCode: "LAUNCH_FAILED",
      question: null,
      summary:
        e.phase === "claimed" && !e.agentId
          ? "이어서 쓴 메시지를 보내지 않았어요."
          : "이어서 보낸 메시지의 전달을 확인하지 못했어요. 세션에서 확인해 주세요.",
    });
  }

  private async reconcile(e: Ledger) {
    if (e.parentId) return this.failDelivery(e);
    let ids: string[] | null = null;
    try {
      ids = await this.o.launcher.findByLabel("instruction", e.id);
    } catch {
      ids = null;
    }
    if (ids && ids.length === 1) {
      e.agentId = ids[0];
      e.phase = "running";
      e.launchedAt ??= this.iso();
      await this.save(e);
      this.note(e.id, "ADOPTED");
      await this.reportRunning(e);
      return;
    }
    // "claimed": the launch never started. A successful lookup with no session
    // means it did not start either. Anything else is uncertain.
    const uncertain = e.phase !== "claimed" && (ids === null || ids.length > 1);
    if (uncertain) {
      e.launchUncertain = true;
      this.note(e.id, "LAUNCH_UNCERTAIN");
    }
    await this.finish(e, {
      status: "failed",
      errorCode: "LAUNCH_FAILED",
      summary: uncertain
        ? "실행 여부를 확인하지 못해 다시 실행하지 않았어요. Paseo에서 " +
          e.sessionName +
          " 세션이 있는지 확인해 주세요."
        : "실행되지 않은 것을 확인했어요. 다시 실행하지 않았어요. 필요하면 다시 지시해 주세요.",
      question: null,
    });
  }

  private async claimAndLaunch(slots: number) {
    // Switch check 1: immediately before claim; the dispatch lock must still be ours.
    if (!switchOn(await loadConfig(this.o.root, this.o.home))) return;
    if (!(await this.holdsLock())) {
      this.lockHeld = false;
      return;
    }
    const capacity = Math.max(0, Math.min(2, slots));
    if (!capacity) return;
    let claimed: { enabled: boolean; items: unknown[] };
    try {
      claimed = await this.o.api.claim(capacity);
    } catch {
      this.log("instruction claim CLAIM_FAILED");
      return;
    }
    if (!claimed.enabled) return;
    let launched = 0;
    for (const raw of claimed.items) {
      const item = this.parseItem(raw);
      if (!item) {
        this.log("instruction claim INVALID_ITEM");
        continue;
      }
      await this.launchOne(item, launched++ >= capacity);
    }
  }

  private parseItem(raw: unknown): ClaimedItem | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !UUID.test(r.id)) return null;
    if (
      r.parentId != null &&
      (typeof r.parentId !== "string" || !UUID.test(r.parentId))
    )
      return null;
    return {
      parentId: typeof r.parentId === "string" ? r.parentId : null,
      agent: r.agent === "makima" || r.agent === "reze" ? r.agent : null,
      id: r.id,
      text: typeof r.text === "string" ? r.text : "",
      target: validTarget(r.target),
      endLevel: END_LEVELS.includes(r.end_level as EndLevel)
        ? (r.end_level as EndLevel)
        : null,
    };
  }

  private async launchOne(item: ClaimedItem, overCapacity: boolean) {
    const e: Ledger = {
      ...(item.parentId ? { parentId: item.parentId } : {}),
      schemaVersion: 1,
      id: item.id,
      attemptId: randomUUID(),
      sessionName: "sites-" + item.id.slice(0, 8),
      phase: "claimed",
      target: item.target,
      endLevel: item.endLevel,
      claimedAt: this.iso(),
      agentId: null,
      launchedAt: null,
      runningReported: false,
      idleSince: null,
      resultRequestedAt: null,
      final: null,
      finalReported: false,
      finishedAt: null,
    };
    // The ledger comes first; without it nothing is launched.
    try {
      // A repeated delivery must never replace an existing attempt.
      await mkdir(this.entryDir(e.id), { mode: 0o700 });
      await this.save(e);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return;
      this.note(e.id, "LEDGER_WRITE_FAILED");
      await this.o.api
        .status(e.id, {
          status: "failed",
          errorCode: "LAUNCH_FAILED",
          summary: "Mac에 실행 기록을 남기지 못해 실행하지 않았어요.",
        })
        .catch(() => {});
      return;
    }
    this.note(e.id, "CLAIMED");
    if (overCapacity || !item.text.trim()) {
      return this.finish(e, {
        status: "failed",
        errorCode: "LAUNCH_FAILED",
        summary: overCapacity
          ? "Mac의 동시 실행 한도를 넘어 실행하지 않았어요."
          : "지시 본문이 비어 있어 실행하지 않았어요.",
        question: null,
      });
    }
    const dir = this.entryDir(e.id);
    const instructionFile = path.join(dir, "instruction.md");
    const resultFile = path.join(dir, "result.json");
    const config = await loadConfig(this.o.root, this.o.home);
    // Switch check 2: immediately before launch.
    if (!switchOn(config)) {
      return this.finish(e, {
        status: "failed",
        errorCode: "BRIDGE_DISABLED",
        summary: "Mac의 지시 실행 스위치가 꺼져 있어 실행하지 않았어요.",
        question: null,
      });
    }
    try {
      await writePrivateFile(instructionFile, item.text);
    } catch {
      return this.finish(e, {
        status: "failed",
        errorCode: "LAUNCH_FAILED",
        summary: "지시 파일을 만들지 못해 실행하지 않았어요.",
        question: null,
      });
    }
    const preMerge = e.endLevel === "pre_merge";
    const prompt = buildPreamble({
      id: e.id,
      attemptId: e.attemptId,
      instructionFile,
      resultFile,
      target: e.target,
      endLevel: e.endLevel,
    });
    if (item.parentId) return this.sendReply(e, item.parentId, prompt);
    const profile = item.agent ? config.agents[item.agent] : config;
    const spec: LaunchSpec = {
      title: e.sessionName,
      provider: profile.provider,
      model: profile.model,
      mode: profile.mode,
      cwd: preMerge ? config.preMergeCwd : config.cwd,
      ...(preMerge ? { newWorkspace: "worktree" as const } : {}),
      labels: { source: "sites", instruction: e.id },
      prompt,
    };
    e.phase = "launching";
    await this.save(e);
    let agentId: string | null = null;
    try {
      const st = await stat(spec.cwd);
      if (!st.isDirectory()) throw new Error("CWD_INVALID");
      agentId = (await this.o.launcher.launch(spec)).agentId;
    } catch {
      // The launch may have reached the daemon before failing: look for our label.
      const ids = await this.o.launcher
        .findByLabel("instruction", e.id)
        .catch(() => null);
      if (ids && ids.length === 1) agentId = ids[0];
      else {
        const uncertain = ids === null || ids.length > 1;
        if (uncertain) e.launchUncertain = true;
        this.note(e.id, uncertain ? "LAUNCH_UNCERTAIN" : "LAUNCH_FAILED");
        return this.finish(e, {
          status: "failed",
          errorCode: "LAUNCH_FAILED",
          summary:
            ids === null || ids.length > 1
              ? "실행 여부를 확인하지 못해 다시 실행하지 않았어요. Paseo에서 " +
                e.sessionName +
                " 세션이 있는지 확인해 주세요."
              : preMerge
                ? "앱 저장소의 독립 worktree에서 실행하지 못했어요. 메인 작업 트리에서 대신 실행하지 않았어요."
                : "실행기를 띄우지 못했어요. 다시 실행하지 않았어요.",
          question: null,
        });
      }
    }
    await this.started(e, agentId);
  }

  private async sendReply(e: Ledger, parentId: string, prompt: string) {
    const entries = await this.entries();
    const parent = entries.find((row) => row?.id === parentId);
    const agentId = parent?.agentId;
    const info =
      agentId && AGENT_ID.test(agentId)
        ? await this.o.launcher.inspect(agentId).catch(() => null)
        : null;
    if (
      !parent ||
      !agentId ||
      !info ||
      info.archived ||
      ["closed", "error"].includes(info.status)
    ) {
      return this.finish(e, {
        status: "failed",
        errorCode: "THREAD_LOST",
        question: null,
        summary:
          "이 대화의 Paseo 세션을 찾을 수 없어요. 새 지시를 보내 주세요.",
      });
    }
    if (
      info.status !== "idle" ||
      info.pendingPermissions > 0 ||
      entries.some((row) => row?.agentId === agentId && occupiesSlot(row))
    ) {
      return this.finish(e, {
        status: "failed",
        errorCode: "THREAD_BUSY",
        question: null,
        summary: "이 대화의 세션이 작업 중이거나 권한을 기다리고 있어요.",
      });
    }
    const promptFile = path.join(this.entryDir(e.id), "follow-up.md");
    e.sessionName = parent.sessionName;
    try {
      await writePrivateFile(promptFile, prompt);
      // Record the recipient before send. Recovery never sends this turn again.
      e.phase = "launching";
      e.agentId = agentId;
      await this.save(e);
      await this.o.launcher.send(agentId, promptFile);
    } catch {
      return this.failDelivery(e);
    }
    await this.started(e, agentId);
  }

  private async started(e: Ledger, agentId: string) {
    e.agentId = agentId;
    e.phase = "running";
    e.launchedAt = this.iso();
    await this.save(e);
    this.note(e.id, e.parentId ? "SENT" : "LAUNCHED");
    await this.reportRunning(e);
  }

  private async reportRunning(e: Ledger) {
    if (e.runningReported) return true;
    try {
      await this.o.api.status(e.id, {
        status: "running",
        sessionName: e.sessionName,
      });
    } catch (err) {
      if (!rejected(err)) {
        this.note(e.id, "REPORT_RETRY");
        return false;
      }
      const outcome = conflictOutcome("running", err as ApiError);
      if (outcome === "acked") this.note(e.id, "REPORT_ACKED");
      else {
        // The site failed the claim (or refused for good): keep tracking the agent
        // (it still holds a slot) but stop reporting this instruction.
        e.rejected = {
          status: (err as ApiError).status,
          report: "running",
          at: this.iso(),
        };
        this.note(
          e.id,
          outcome === "claim_lost" ? "CLAIM_LOST" : "REPORT_REJECTED",
        );
      }
    }
    e.runningReported = true;
    await this.save(e);
    this.note(e.id, "RUNNING");
    return true;
  }

  private async finish(e: Ledger, final: Final, ended = false) {
    e.final = final;
    if (ended) e.agentEnded = true;
    e.phase = "finished";
    e.finishedAt = this.iso();
    await this.save(e);
    await this.reportFinal(e);
  }

  /** Idempotent upload of the decided result; never relaunches. */
  private async reportFinal(e: Ledger): Promise<void> {
    if (!e.final || e.finalReported) return;
    if (e.launchedAt && !(await this.reportRunning(e))) return;
    if (e.rejected) {
      e.finalReported = true;
      await this.save(e);
      this.note(e.id, "FINAL_NOT_SENT");
      return;
    }
    const f = e.final;
    const body: StatusBody = { status: f.status };
    if (e.agentId || e.launchUncertain) body.sessionName = e.sessionName;
    if (f.summary) body.summary = f.summary;
    if (f.question) body.question = f.question;
    if (f.errorCode) body.errorCode = f.errorCode;
    try {
      await this.o.api.status(e.id, body);
    } catch (err) {
      if (!rejected(err)) {
        this.note(e.id, "REPORT_RETRY");
        return;
      }
      const outcome = conflictOutcome(f.status, err as ApiError);
      if (outcome === "acked") {
        // An earlier send of this result landed; only its response was lost.
        this.note(e.id, "REPORT_ACKED");
        e.finalReported = true;
        await this.save(e);
        this.note(
          e.id,
          f.status.toUpperCase() + (f.errorCode ? " " + f.errorCode : ""),
        );
        return;
      }
      // A refused body would leave the row running and holding the site's slot:
      // send one fixed failure instead.
      if (err instanceof ApiError && err.status === 400 && !e.fallback) {
        e.fallback = true;
        e.final = {
          status: "failed",
          errorCode: "RESULT_INVALID",
          summary:
            "결과를 Sites 형식으로 보내지 못했어요. Paseo 세션 " +
            e.sessionName +
            "에서 확인해 주세요.",
          question: null,
        };
        await this.save(e);
        this.note(e.id, "REPORT_FALLBACK");
        return this.reportFinal(e);
      }
      e.rejected = {
        status: (err as ApiError).status,
        report: "final",
        at: this.iso(),
      };
      this.note(
        e.id,
        outcome === "claim_lost" ? "CLAIM_LOST" : "REPORT_REJECTED",
      );
    }
    e.finalReported = true;
    await this.save(e);
    this.note(
      e.id,
      f.status.toUpperCase() + (f.errorCode ? " " + f.errorCode : ""),
    );
  }

  /** inspect with one retry, at most once per pollSeconds per instruction. */
  private async poll(e: Ledger, config: LoadedConfig) {
    const now = this.now();
    if (!e.agentId || now < (this.nextPoll.get(e.id) ?? 0)) return null;
    this.nextPoll.set(e.id, now + config.pollSeconds * 1000);
    try {
      return await this.o.launcher.inspect(e.agentId);
    } catch {
      try {
        return await this.o.launcher.inspect(e.agentId);
      } catch {
        this.note(e.id, "INSPECT_FAILED");
        return null;
      }
    }
  }

  private async advance(e: Ledger, config: LoadedConfig, launcherUp: boolean) {
    if (e.final) {
      await this.reportFinal(e);
      // An uncertain launch: look for exactly one labelled session every tick and
      // follow it to its end. Nothing is relaunched and nothing more is reported.
      if (!e.agentId && e.launchUncertain) {
        const ids = await this.o.launcher
          .findByLabel("instruction", e.id)
          .catch(() => null);
        if (ids && ids.length === 1) {
          e.agentId = ids[0];
          e.launchUncertain = false;
          await this.save(e);
          this.note(e.id, "ADOPTED");
        }
      }
      // After needs_user (permission wait), TIMEOUT or a lost claim the agent may
      // still be working: it keeps its slot until inspect shows it has ended.
      if (e.agentId && !e.agentEnded) {
        const info = await this.poll(e, config);
        if (info && agentEnded(info)) {
          e.agentEnded = true;
          await this.save(e);
          this.note(e.id, "AGENT_ENDED");
        }
      }
      return;
    }
    if (e.parentId && e.phase !== "running") return this.failDelivery(e);
    if (!e.agentId) {
      if (this.recovered && launcherUp) await this.reconcile(e);
      return;
    }
    if (!e.runningReported) await this.reportRunning(e);
    const now = this.now();
    const info = await this.poll(e, config);
    if (!info) return;
    if (info.pendingPermissions > 0) {
      return this.finish(e, {
        status: "needs_user",
        errorCode: "PERMISSION_PENDING",
        summary:
          "에이전트가 권한 요청에서 멈췄어요. 자동으로 허용하지 않았어요.",
        question:
          "Paseo 세션 " + e.sessionName + "에서 권한 요청을 확인해 주세요.",
      });
    }
    if (info.status === "running" || info.status === "initializing") {
      if (e.idleSince) {
        e.idleSince = null;
        await this.save(e);
      }
      const limit = config.stopAfterMinutes;
      if (
        limit > 0 &&
        e.launchedAt &&
        now - Date.parse(e.launchedAt) >= limit * 60_000
      ) {
        try {
          await this.o.launcher.stop(e.agentId);
        } catch {
          this.note(e.id, "STOP_FAILED");
          return;
        }
        return this.finish(e, {
          status: "failed",
          errorCode: "TIMEOUT",
          summary:
            "실행 시간이 " +
            limit +
            "분을 넘어 멈췄어요. Paseo 세션 " +
            e.sessionName +
            "에서 이어받을 수 있어요.",
          question: null,
        });
      }
      return;
    }
    const result = await readResultFile(this.ledgerDir, e.id, e.attemptId);
    if (result.kind === "valid")
      return this.finish(e, buildFinal(result.value, e.sessionName), true);
    if (result.kind === "invalid") {
      return this.finish(
        e,
        {
          status: "failed",
          errorCode: "RESULT_INVALID",
          summary:
            "결과 파일 형식이 맞지 않아요. Paseo 세션 " +
            e.sessionName +
            "에서 확인해 주세요.",
          question: null,
        },
        true,
      );
    }
    if (info.status !== "idle") {
      return this.finish(
        e,
        {
          status: "failed",
          errorCode: "AGENT_FAILED",
          summary:
            "에이전트가 결과 없이 멈췄어요. Paseo 세션 " +
            e.sessionName +
            "에서 확인해 주세요.",
          question: null,
        },
        true,
      );
    }
    if (!e.idleSince) {
      e.idleSince = this.iso();
      await this.save(e);
      return;
    }
    if (now - Date.parse(e.idleSince) < this.graceMs) return;
    if (!e.resultRequestedAt) {
      const requestFile = path.join(this.entryDir(e.id), "result-request.md");
      try {
        await writePrivateFile(
          requestFile,
          buildResultRequest(
            e.id,
            path.join(this.entryDir(e.id), "result.json"),
          ),
        );
        await this.o.launcher.send(e.agentId, requestFile);
      } catch {
        this.note(e.id, "RESULT_REQUEST_FAILED");
      }
      e.resultRequestedAt = this.iso();
      e.idleSince = null;
      await this.save(e);
      this.note(e.id, "RESULT_REQUESTED");
      return;
    }
    return this.finish(
      e,
      {
        status: "failed",
        errorCode: "RESULT_MISSING",
        summary:
          "결과 파일이 없어요. Paseo 세션 " +
          e.sessionName +
          "에서 확인해 주세요.",
        question: null,
      },
      true,
    );
  }

  /** Deletes reported entries after the retention period. */
  private async cleanup(retentionDays: number) {
    const cutoff = this.now() - retentionDays * 86400_000;
    for (const e of await this.entries()) {
      if (
        !e ||
        !e.finalReported ||
        occupiesSlot(e) ||
        !e.finishedAt ||
        Date.parse(e.finishedAt) > cutoff
      )
        continue;
      const dir = this.entryDir(e.id);
      const st = await lstat(dir).catch(() => null);
      if (st?.isDirectory() && !st.isSymbolicLink()) {
        await rm(dir, { recursive: true, force: true });
        this.nextPoll.delete(e.id);
        this.note(e.id, "PRUNED");
      }
    }
  }
}
