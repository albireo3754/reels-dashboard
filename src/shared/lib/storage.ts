import { mkdir, writeFile, realpath, lstat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { errorMessage } from "./errors";
import { readJsonFile, writeJsonAtomic } from "./fs";
import { emptyDashboard, type Dashboard } from "../contracts";
import { validateDashboard } from "../data";
import {
  profileStore,
  STALE_DASHBOARD,
  storeFileOf,
  type UnifiedStore,
} from "./store/unified-store";
export function safeDocumentName(name: unknown): string {
  if (
    typeof name !== "string" ||
    name.length > 120 ||
    !name.match(/^[A-Za-z0-9가-힣_-]+(?:\.json)?$/)
  )
    throw new Error("Invalid document name");
  return name.replace(/\.json$/, "");
}
/** dashboard.json exists but cannot be used, which no change to a request can fix. */
export class StoreUnreadable extends Error {
  readonly code: unknown;
  constructor(
    readonly file: string,
    cause: unknown,
  ) {
    super(errorMessage(cause), { cause });
    this.code = (cause as { code?: unknown } | null)?.code;
  }
}
/**
 * The cards of one app profile. Once the profile has the unified store (`reels.sqlite`, created
 * by `reels store migrate --apply`) every read and write goes there and dashboard.json is never
 * touched again; before that, dashboard.json stays the store. Callers see the same API either way.
 */
export class LocalStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(readonly root: string) {}
  /** The unified store when this profile has one. */
  unified(): UnifiedStore | undefined {
    try {
      return profileStore(this.root);
    } catch (error) {
      throw new StoreUnreadable(storeFileOf(this.root), error);
    }
  }
  async initialize() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await mkdir(path.join(this.root, "documents"), {
      recursive: true,
      mode: 0o700,
    });
  }
  async load(): Promise<Dashboard> {
    const store = this.unified();
    if (store)
      try {
        return store.dashboard();
      } catch (error) {
        throw new StoreUnreadable(store.file, error);
      }
    const file = path.join(this.root, "dashboard.json");
    try {
      return await readJsonFile(file, validateDashboard, () => ({
        ...emptyDashboard(),
        updatedAt: "1970-01-01T00:00:00.000Z",
      }));
    } catch (error) {
      throw new StoreUnreadable(file, error);
    }
  }
  async update(
    change: (current: Dashboard) => Dashboard | Promise<Dashboard>,
    expectedUpdatedAt?: string,
  ): Promise<Dashboard> {
    const operation = this.queue.then(async () => {
      const store = this.unified();
      if (store) return this.updateStore(store, change, expectedUpdatedAt);
      const current = await this.load();
      if (
        expectedUpdatedAt !== undefined &&
        current.updatedAt !== expectedUpdatedAt
      )
        throw new Error(
          "STALE_DASHBOARD: 현황이 변경됐어요. 다시 조회하고 수정해주세요.",
        );
      const valid = validateDashboard(await change(structuredClone(current)));
      valid.updatedAt = new Date(
        Math.max(Date.now(), Date.parse(current.updatedAt) + 1),
      ).toISOString();
      await this.atomic(path.join(this.root, "dashboard.json"), valid);
      return valid;
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  /**
   * Optimistic write: `change` runs outside the lock on a fresh read, and the write commits only
   * if no other process wrote in between. Without an expected revision a lost race retries.
   */
  private async updateStore(
    store: UnifiedStore,
    change: (current: Dashboard) => Dashboard | Promise<Dashboard>,
    expectedUpdatedAt?: string,
  ): Promise<Dashboard> {
    for (let attempt = 0; ; attempt++) {
      const current = store.dashboard();
      if (expectedUpdatedAt !== undefined && current.updatedAt !== expectedUpdatedAt)
        throw new Error(STALE_DASHBOARD);
      const next = await change(structuredClone(current));
      try {
        return store.transaction(() => store.writeDashboard(next, current.updatedAt));
      } catch (error) {
        const stale = (error as Error)?.message === STALE_DASHBOARD;
        if (!stale || expectedUpdatedAt !== undefined || attempt >= 3) throw error;
      }
    }
  }
  async save(value: unknown, expectedUpdatedAt?: string) {
    await this.update(() => validateDashboard(value), expectedUpdatedAt);
  }
  async document(name: string, data: unknown): Promise<string> {
    const clean = safeDocumentName(name);
    const file = path.join(
      this.root,
      "documents",
      `${clean}-${randomUUID()}.json`,
    );
    const json = JSON.stringify(data, null, 2);
    if (json === undefined || json.length > 1024 * 1024)
      throw new Error("Invalid or oversized document");
    await writeFile(file, json + "\n", { flag: "wx", mode: 0o600 });
    return realpath(file);
  }
  atomic(file: string, data: unknown) {
    return writeJsonAtomic(file, data, { mode: 0o600 });
  }
}
export async function resolveGrantedFile(
  file: unknown,
  grants: Set<string>,
): Promise<string> {
  if (typeof file !== "string" || !path.isAbsolute(file))
    throw new Error("File access was not granted");
  let resolved: string;
  try {
    // Parent aliases such as /var and /private/var can name the same evidence
    // file. Reject symlinks at the file itself, then check the canonical grant.
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink())
      throw new Error("Not a regular file");
    resolved = await realpath(file);
  } catch {
    throw new Error("File access was not granted");
  }
  const granted = [...grants].some(
    (candidate) =>
      candidate === resolved ||
      (process.platform === "darwin" &&
        candidate.normalize("NFC") === resolved.normalize("NFC")),
  );
  if (!granted) throw new Error("File access was not granted");
  return resolved;
}
