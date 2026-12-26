import { mkdir, writeFile, realpath, lstat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { errorMessage } from "../../shared/lib/errors";
import { readJsonFile, writeJsonAtomic } from "../../shared/node/fs";
import { emptyDashboard, type Dashboard } from "../../domain/content/project";
import { validateDashboard } from "../../domain/content/data";
import {
  acquireDashboardWriteLock,
  hasStore,
  migrationHolder,
  profileStore,
  STALE_DASHBOARD,
  storeFileOf,
  type UnifiedStore,
} from "./unified-store";

/** How long a dashboard.json save waits for a running migration before it gives up. */
const MIGRATION_WAIT_MS = 30_000;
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
      for (let attempt = 0; ; attempt++) {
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
        const outcome = await this.writeLegacy(current.updatedAt, valid);
        if (outcome === "written") return valid;
        // The profile moved to the unified store, or another process wrote dashboard.json, while
        // `change` ran. A pinned revision is now stale; otherwise recompute on the current store.
        if (expectedUpdatedAt !== undefined || attempt >= 3)
          throw new Error(STALE_DASHBOARD);
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
  /**
   * Writes dashboard.json under the profile's write lock, which `reels store migrate --apply` also
   * holds from its source read to the store rename. The write goes ahead only while no migration
   * is running, the profile still has no unified store and the file is still at `base`, so a save
   * that started before a migration can never land in the retired file after it. While a
   * migration runs the save lets go of the write lock and waits.
   */
  private async writeLegacy(
    base: string,
    value: Dashboard,
  ): Promise<"written" | "switched" | "changed"> {
    const deadline = Date.now() + MIGRATION_WAIT_MS;
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    for (;;) {
      const lock = acquireDashboardWriteLock(this.root);
      let heldBy: number;
      if ("release" in lock) {
        try {
          const migrating = migrationHolder(this.root);
          if (migrating !== undefined) heldBy = migrating;
          else {
            if (hasStore(this.root)) return "switched";
            const file = path.join(this.root, "dashboard.json");
            const now = await readJsonFile(file, validateDashboard, () => ({
              ...emptyDashboard(),
              updatedAt: "1970-01-01T00:00:00.000Z",
            }));
            if (now.updatedAt !== base) return "changed";
            await this.atomic(file, value);
            return "written";
          }
        } finally {
          lock.release();
        }
      } else heldBy = lock.heldBy;
      if (Date.now() > deadline)
        throw new Error(
          `MIGRATION_RUNNING: 저장소 전환이나 다른 저장(pid ${heldBy})이 끝나지 않아 저장하지 못했어요. 잠시 뒤 다시 시도해주세요.`,
        );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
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
