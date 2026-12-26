import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { parseEnv } from "node:util";
import { z } from "zod";
import {
  apiCreditFeatureOn, apiCreditFeatures, creditProviderList, isApiCreditFeature,
  type ApiCredit, type ApiCreditFeatureId, type ApiCreditFeatureState, type ApiCreditObservation, type ApiCreditReason,
  type CreditProvider,
} from "../../domain/credit/api-credit";
import { isPrivateFile, readPrivateFile } from "../../shared/node/private-file";

// A reading older than this is shown as stale. It does not stop calls.
const MAX_AGE = 8 * 24 * 60 * 60 * 1000;
/** The credit journal is one small JSON line per reservation; anything larger is not ours. */
const JOURNAL_LIMIT = 4 * 1024 * 1024;
const MICRO_USD = 1_000_000;
/** macOS open(2) flag: take an exclusive flock atomically with the open. Not in node:fs constants. */
const O_EXLOCK = 0x20;
const providerList = creditProviderList;
/**
 * The on-disk names predate the shared credit (they began with meeting notes). They stay as they
 * are: the app and the `reels blog-outreach` CLI open the same files and lock, and an installed
 * build and a newer CLI must keep agreeing on them.
 */
const ledgerFiles = {
  observations: "meeting-credit-observations.json",
  journal: "meeting-credit-reservations.jsonl",
  lock: "meeting-credit.lock",
} as const;
const keyName = { openai: "OPENAI_API_KEY", claude: "ANTHROPIC_API_KEY" } as const;
const scopeName = { openai: "OPENAI_BASE_URL", claude: "ANTHROPIC_BASE_URL" } as const;
const baseUrl = { openai: "https://api.openai.com/v1", claude: "https://api.anthropic.com/v1" } as const;
const claudeConsoleKey = /^sk-ant-(?:api[A-Za-z0-9_-]+|(?!admin|oat|ort|oauth|svc|workload)[A-Za-z0-9_-]{99})$/;
const validUsd = (usd: unknown): usd is number => typeof usd === "number" &&
  Number.isFinite(usd) && usd >= 0 && usd <= 10_000;

/**
 * The official console key for a provider: the process environment, or an owner-only dotenv named by
 * REELS_API_CREDENTIALS_FILE (older name REELS_MEETING_CREDENTIALS_FILE), else the default file.
 */
export async function officialApiKey(provider: CreditProvider, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const named = env.REELS_API_CREDENTIALS_FILE ?? env.REELS_MEETING_CREDENTIALS_FILE;
  const file = named ?? (!env[keyName[provider]]
    ? path.join(os.homedir(), ".config", "reels-dashboard", "meeting-credentials.env") : undefined);
  let config = env;
  if (file) {
    if (!path.isAbsolute(file)) return;
    config = await readPrivateFile(file, 128 * 1024).then(parseEnv).catch(() => ({}));
  }
  // Never re-target a provider-compatible proxy's key to the official API.
  const scope = config[scopeName[provider]] ?? env[scopeName[provider]];
  if (scope) {
    try {
      const parsed = new URL(scope);
      if (parsed.username || parsed.password || parsed.search || parsed.hash ||
        parsed.origin !== new URL(baseUrl[provider]).origin ||
        !["", "/", "/v1", "/v1/"].includes(parsed.pathname)) return;
    } catch { return; }
  }
  const key = config[keyName[provider]]?.trim();
  if (!key || /\s/.test(key)) return;
  // Claude Console issues workspace keys with and without the older api marker.
  if (provider === "openai" ? !key.startsWith("sk-proj-") : !claudeConsoleKey.test(key)) return;
  return key;
}

type CreditValue = {
  observedAt: string; expiresAt: string; totalUsd: number; remainingUsd: number;
  exclusiveSpend: boolean; inferredGrant?: boolean;
};
type ObservationRead = { value: CreditValue } | { reason: ApiCreditReason; observedAt?: string; expiresAt?: string };
function readObservation(raw: unknown, now: number): ObservationRead {
  if (!raw || typeof raw !== "object") return { reason: "no-observation" };
  const o = raw as Partial<CreditValue>;
  if (typeof o.observedAt !== "string" || typeof o.expiresAt !== "string" ||
    !validUsd(o.totalUsd) || o.totalUsd === 0 || !validUsd(o.remainingUsd) ||
    o.remainingUsd > o.totalUsd) return { reason: "invalid-observation" };
  const observed = Date.parse(o.observedAt), expires = Date.parse(o.expiresAt);
  if (!Number.isFinite(observed) || !Number.isFinite(expires) || observed > now ||
    expires <= observed) return { reason: "invalid-observation" };
  // The dates only, so the sidebar can say which input to renew; the old amounts are not shown.
  if (expires <= now) return { reason: "credit-expired", observedAt: o.observedAt, expiresAt: o.expiresAt };
  if (now - observed > MAX_AGE) return { reason: "stale-observation", observedAt: o.observedAt, expiresAt: o.expiresAt };
  return { value: { ...o, exclusiveSpend: o.exclusiveSpend === true } as CreditValue };
}
/** A reservation this recent without a settle line may still be in flight; its charge could miss a new reading (a warning only). */
const IN_FLIGHT = 15 * 60 * 1000;

/** IPC input for `ApiCreditGuard.recordObservation`; the guard checks the ranges again. */
export const apiCreditObservationInput = z.object({
  provider: z.enum(creditProviderList),
  totalUsd: z.number().positive().max(10_000),
  remainingUsd: z.number().min(0).max(10_000),
  expiresAt: z.string().datetime({ offset: true }),
  exclusiveSpend: z.boolean(),
}).strict();

/** The narrow surface a feature needs to spend the credit. */
export type ApiCreditLeaser = Pick<ApiCreditGuard, "credits" | "reserveLease" | "settle">;

export class ApiCreditGuard {
  // The desktop single-instance lock plus this serialized in-process queue make
  // reservations atomic across simultaneous requests in the only app instance.
  private queue = Promise.resolve();
  constructor(private root: string, private env = process.env, private now = Date.now) {}
  private files() {
    return {
      observations: path.join(this.root, ledgerFiles.observations),
      journal: path.join(this.root, ledgerFiles.journal),
    };
  }
  /**
   * One provider's balance and the per-feature view of it. Calls depend only on the official key and
   * the feature's own switch (2026-12-11): the balance reading, its age and expiry, the ledger and the
   * 10% reserve are shown for analysis and never stop a call. The provider answers whether it works.
   */
  private async inspect(provider: CreditProvider) {
    const now = this.now();
    const { observations, journal } = this.files();
    const key = await officialApiKey(provider, this.env);
    const ready = Boolean(key);
    const build = (balance: Partial<ApiCredit>, balanceReason?: ApiCreditReason, spent = new Map<string, number>()) => {
      const features: ApiCreditFeatureState[] = (Object.keys(apiCreditFeatures) as ApiCreditFeatureId[])
        .filter(id => (apiCreditFeatures[id].providers as readonly string[]).includes(provider))
        .map(id => {
          const on = apiCreditFeatureOn(id, this.env, provider);
          return { id, label: apiCreditFeatures[id].label, switchName: apiCreditFeatures[id].switchName,
            on, callable: ready && on !== false, spentUsd: (spent.get(id) ?? 0) / MICRO_USD };
        });
      const enabled = features.some(item => item.on === true && item.callable);
      // Why calls are off first; otherwise why the balance is unknown (information only).
      const reason: ApiCreditReason | undefined = !key ? "no-key" : balanceReason;
      const credit: ApiCredit = { provider, status: "unknown", ready, enabled, ...balance, ...(reason ? { reason } : {}), features };
      return { credit, key };
    };
    const data = await readPrivateFile(observations, 16_384).then(s => JSON.parse(s)).catch(() => null);
    const read = readObservation(data?.[provider], now);
    if (!("value" in read)) {
      const { reason, observedAt, expiresAt } = read;
      return build(observedAt ? { observedAt, expiresAt } : {}, reason);
    }
    const observation = read.value;
    let spend = 0;
    const spentByFeature = new Map<string, number>();
    try {
      const lines = await readPrivateFile(journal, JOURNAL_LIMIT)
        .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
      const observedMs = Date.parse(observation.observedAt);
      const reservedById = new Map<string, number>();
      const settledById = new Map<string, number>();
      const featureById = new Map<string, string>();
      let legacySpend = 0;
      for (const line of lines.split("\n").filter(Boolean)) {
        const item = JSON.parse(line);
        const isSettle = item.type === "settle";
        if (!providerList.includes(item.provider) || !Number.isSafeInteger(item.at) ||
          !Number.isSafeInteger(item.microUsd) || (isSettle ? item.microUsd < 0 : item.microUsd <= 0)) {
          return build({}, "invalid-ledger");
        }
        if (isSettle && (typeof item.id !== "string" || !item.id)) return build({}, "invalid-ledger");
        // An unsettled reservation counts at its reserved upper bound; a settle line replaces it.
        if (item.provider !== provider || item.at < observedMs) continue;
        if (isSettle) {
          settledById.set(item.id, item.microUsd);
        } else if (typeof item.id === "string" && item.id) {
          reservedById.set(item.id, (reservedById.get(item.id) ?? 0) + item.microUsd);
          // Lines written before features were recorded count toward the balance, not a feature.
          if (isApiCreditFeature(item.feature)) featureById.set(item.id, item.feature);
        } else {
          legacySpend += item.microUsd;
        }
      }
      spend = legacySpend;
      for (const [id, reservedMicro] of reservedById) {
        const used = settledById.has(id) ? settledById.get(id)! : reservedMicro;
        spend += used;
        const feature = featureById.get(id);
        if (feature) spentByFeature.set(feature, (spentByFeature.get(feature) ?? 0) + used);
      }
    } catch { return build({}, "invalid-ledger"); }
    const usable = Math.max(0, Math.floor(observation.remainingUsd * MICRO_USD) - spend);
    return build({
      status: spend > 0 ? "estimated" : "snapshot",
      totalUsd: observation.totalUsd, remainingUsd: usable / MICRO_USD,
      observedRemainingUsd: observation.remainingUsd,
      ...(observation.inferredGrant === true ? { inferredGrant: true } : {}),
      observedAt: observation.observedAt, expiresAt: observation.expiresAt,
      exclusiveSpend: observation.exclusiveSpend,
    }, undefined, spentByFeature);
  }
  async credits(): Promise<ApiCredit[]> {
    return Promise.all(providerList.map(async provider => (await this.inspect(provider)).credit));
  }
  /**
   * Store a balance the operator just read in the provider console, observed now. Only this
   * provider's entry changes. A recent reservation without a settle line may not be in the console
   * figure yet; it does not stop the entry (the balance is shown, never gates a call) and is
   * returned as `unsettledCalls` on this provider's entry so the operator can re-read later.
   * The amounts are the operator's reading; nothing is fetched from the provider.
   */
  recordObservation(input: ApiCreditObservation): Promise<ApiCredit[]> {
    const operation = this.queue.then(() => this.locked(async () => {
      const now = this.now();
      const { provider, totalUsd, remainingUsd, expiresAt, exclusiveSpend } = input;
      if (!providerList.includes(provider)) throw new Error("알 수 없는 제공자예요.");
      if (!validUsd(totalUsd) || totalUsd === 0) throw new Error("총 크레딧은 0보다 크고 10,000달러 이하여야 해요.");
      if (!validUsd(remainingUsd) || remainingUsd > totalUsd) throw new Error("남은 잔액은 0 이상, 총 크레딧 이하여야 해요.");
      const expires = Date.parse(expiresAt);
      if (!Number.isFinite(expires) || expires <= now) throw new Error("만료 시각은 지금보다 뒤여야 해요.");
      if (typeof exclusiveSpend !== "boolean") throw new Error("앱 밖 사용 여부를 골라 주세요.");
      const { observations, journal } = this.files();
      const lines = await readPrivateFile(journal, JOURNAL_LIMIT)
        .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
      const unsettled = new Map<string, number>();
      for (const line of lines.split("\n").filter(Boolean)) {
        const item = JSON.parse(line);
        if (item.provider !== provider || typeof item.id !== "string") continue;
        if (item.type === "settle") unsettled.delete(item.id);
        else unsettled.set(item.id, item.at);
      }
      const unsettledCalls = [...unsettled.values()].filter(at => Number.isSafeInteger(at) && now - at < IN_FLIGHT).length;
      const current = await readPrivateFile(observations, 16_384).then(s => JSON.parse(s))
        .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return {}; throw error; });
      const next = {
        ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
        [provider]: { observedAt: new Date(now).toISOString(), expiresAt: new Date(expires).toISOString(), totalUsd, remainingUsd, exclusiveSpend },
      };
      const rootStat = await lstat(this.root);
      if (!rootStat.isDirectory() || (rootStat.mode & 0o022)) throw new Error("프로필 폴더 권한이 안전하지 않아 저장하지 않았어요.");
      const temp = observations + "." + randomUUID() + ".tmp";
      const handle = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        await handle.writeFile(JSON.stringify(next, null, 2) + "\n");
        await handle.sync();
      } finally { await handle.close(); }
      await rename(temp, observations).catch(async error => { await unlink(temp).catch(() => {}); throw error; });
      return { unsettledCalls };
    }));
    this.queue = operation.then(() => {}, () => {});
    return operation.then(async done => {
      if (!done) throw new Error("잔액 기록이 잠겨 있어요. 잠시 뒤 다시 시도해 주세요.");
      const credits = await this.credits();
      return done.unsettledCalls > 0
        ? credits.map(item => item.provider === input.provider ? { ...item, unsettledCalls: done.unsettledCalls } : item)
        : credits;
    });
  }
  private async appendJournal(entry: Record<string, unknown>): Promise<boolean> {
    const { journal } = this.files();
    // Recheck this opt-in profile rather than writing to an unsafe location.
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const rootStat = await lstat(this.root);
    if (!rootStat.isDirectory() || (rootStat.mode & 0o022)) return false;
    const handle = await open(journal, constants.O_WRONLY | constants.O_CREAT |
      constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try {
      const stats = await handle.stat();
      if (!isPrivateFile(stats) || stats.size >= JOURNAL_LIMIT) return false;
      await handle.appendFile(JSON.stringify(entry) + "\n");
      await handle.sync();
      return true;
    } finally { await handle.close(); }
  }
  /**
   * Write under a lock: the blog CLI is a second process on the same ledger. On macOS the kernel
   * holds it (O_EXLOCK) and drops it when the process dies, so nothing is ever removed by hand.
   * Elsewhere an exclusive file is used; a leftover one only leaves spend unrecorded.
   */
  private async locked<T>(work: () => Promise<T>): Promise<T | undefined> {
    const file = path.join(this.root, ledgerFiles.lock);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const kernel = process.platform === "darwin";
    const flags = kernel
      ? constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK | O_EXLOCK
      : "wx";
    for (let attempt = 0; attempt < 100; attempt++) {
      const handle = await open(file, flags, 0o600).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EAGAIN" || error.code === "EEXIST") return undefined;
        throw error;
      });
      if (handle) {
        try { return await work(); } finally {
          await handle.close();
          if (!kernel) await unlink(file).catch(() => {});
        }
      }
      await new Promise(done => setTimeout(done, 50));
    }
  }
  /**
   * Hand out the key for one call of `feature` and note its upper-bound cost in the journal so the
   * sidebar can show who spent what. Refused only without the official key or with that feature's
   * switch off. Nothing about the balance is checked, and a journal that cannot be written (lock
   * busy, unsafe folder) does not stop the call: the spend then just goes unrecorded.
   */
  reserveLease(provider: CreditProvider, upperUsd: number, feature: ApiCreditFeatureId): Promise<{ key: string; id: string } | undefined> {
    const operation = this.queue.then(async () => {
      if (!isApiCreditFeature(feature)) return;
      const { credit, key } = await this.inspect(provider);
      if (!key || !credit.features.find(item => item.id === feature)?.callable) return;
      const id = randomUUID();
      if (validUsd(upperUsd) && upperUsd > 0) {
        const microUsd = Math.ceil(upperUsd * MICRO_USD);
        await this.locked(() => this.appendJournal({ type: "reserve", id, provider, feature, microUsd, at: this.now() }))
          .catch(() => false);
      }
      return { key, id };
    });
    this.queue = operation.then(() => {}, () => {});
    return operation.catch(() => undefined);
  }
  settle(provider: CreditProvider, reservationId: string, actualUsd: number): Promise<boolean> {
    const operation = this.queue.then(async () => {
      if (!reservationId || !validUsd(actualUsd) || actualUsd < 0) return false;
      const microUsd = Math.ceil(actualUsd * MICRO_USD);
      return this.appendJournal({ type: "settle", id: reservationId, provider, microUsd, at: this.now() });
    });
    this.queue = operation.then(() => {}, () => {});
    return operation.catch(() => false);
  }
}
