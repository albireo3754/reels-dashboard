import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rename, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { processAlive } from "../../shared/lib/autopilot-store";
import { STORE_FILE } from "../../shared/lib/store/schema";
import {
  acquireDashboardWriteLock,
  acquireMigrationLock,
  closeProfileStores,
  migrationHolder,
  storeFileOf,
  UnifiedStore,
} from "../../shared/lib/store/unified-store";
import { blockers, build, compare, plan } from "./store-migrate-plan";
import { backup, liveWriters, readSources, refuseWriters } from "./store-migrate-sources";
import {
  ACCEPTED_META,
  LINKS_META,
  type MigrateOptions,
  type MigrationReport,
  MigrationRefused,
  SOURCES_META,
} from "./store-migrate-types";

export { lostPaths } from "./store-migrate-sources";
export {
  type LinkFailure,
  type MigrateOptions,
  type MigrationMode,
  MigrationRefused,
  type MigrationReport,
} from "./store-migrate-types";

/** How long apply waits for a dashboard.json save that is writing right now. */
const WRITE_LOCK_WAIT_MS = 30_000;
async function waitForDashboardWriteLock(profile: string, alive: (pid: number) => boolean) {
  const deadline = Date.now() + WRITE_LOCK_WAIT_MS;
  for (;;) {
    const lock = acquireDashboardWriteLock(profile, alive);
    if ("release" in lock) return lock;
    if (Date.now() > deadline)
      throw new MigrationRefused(
        "MIGRATION_RUNNING",
        `dashboard.json 저장(pid ${lock.heldBy})이 끝나지 않아요. 쓰는 프로세스를 종료한 뒤 다시 실행해주세요.`,
      );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * `reels store migrate`. dry-run reads and reports (it writes nothing in the profile or the
 * workflow folder); apply backs the sources up, then creates reels.sqlite from them; verify
 * compares an existing store with the sources. The sources are never changed or removed.
 *
 * Every mode refuses while the app or a workflow server writes the profile. Apply holds the
 * profile's migration lock (the workflow server refuses to start under it) and checks the
 * writers and the sources again right before the store is put in place.
 */
export async function migrateStore(options: MigrateOptions): Promise<MigrationReport> {
  const alive = options.isAlive ?? processAlive;
  const holder = migrationHolder(options.profile, alive);
  if (holder !== undefined)
    throw new MigrationRefused("MIGRATION_RUNNING", `다른 마이그레이션(pid ${holder})이 진행 중이에요. 끝난 뒤 다시 실행해주세요.`);
  const lock = options.mode === "apply" ? acquireMigrationLock(options.profile, alive) : undefined;
  if (lock && "heldBy" in lock)
    throw new MigrationRefused("MIGRATION_RUNNING", `다른 마이그레이션(pid ${lock.heldBy})이 진행 중이에요. 끝난 뒤 다시 실행해주세요.`);
  // With the migration lock held no new dashboard.json save starts; one already writing finishes
  // and lets go. Holding the write lock too keeps dashboard.json still until the store is in place.
  let writeLock: { release(): void } | undefined;
  if (lock) {
    try {
      writeLock = await waitForDashboardWriteLock(options.profile, alive);
    } catch (error) {
      lock.release();
      throw error;
    }
  }
  const file = storeFileOf(options.profile);
  let scratch: string | undefined;
  try {
    scratch = await mkdtemp(path.join(os.tmpdir(), "reels-store-migrate-"));
    refuseWriters(await liveWriters(options, scratch));
    if (options.mode === "verify") {
      if (!existsSync(file))
        throw new MigrationRefused("STORE_MISSING", `${file}이 없어요. 먼저 --apply를 실행해주세요.`);
      const store = UnifiedStore.open(file);
      try {
        // Verify reproduces apply's choices: its --link owners and accepted missing runs.
        const stored = <T>(key: string, fallback: T): T => {
          const value = store.meta(key);
          return value === undefined ? fallback : (JSON.parse(value) as T);
        };
        const p = await plan(
          {
            ...options,
            links: Object.keys(options.links ?? {}).length ? options.links : stored(LINKS_META, {}),
            acceptMissingRuns: options.acceptMissingRuns?.length ? options.acceptMissingRuns : stored(ACCEPTED_META, []),
          },
          path.join(scratch, "sources"),
        );
        const blocked = blockers(p);
        if (blocked) p.report.mismatches.push(blocked.message);
        const expectedFile = path.join(scratch, `expected-${STORE_FILE}`);
        build(expectedFile, p);
        const expected = UnifiedStore.open(expectedFile);
        try {
          p.report.mismatches.push(...compare(store, p, expected));
        } finally {
          expected.close();
        }
        if (store.meta(SOURCES_META) !== p.sources.digest)
          p.report.mismatches.push("sources changed since the store was created (migration_sources differs)");
        p.report.result = p.report.mismatches.length ? "mismatch" : "verified";
        return p.report;
      } finally {
        store.close();
      }
    }
    const p = await plan(options, path.join(scratch, "sources"));
    if (options.mode === "dry-run") return p.report;
    const blocked = blockers(p);
    if (blocked) throw blocked;
    // apply: build into the scratch folder, then either install it or compare with the existing store.
    const built = path.join(scratch, STORE_FILE);
    const digest = build(built, p);
    if (existsSync(file)) {
      closeProfileStores();
      const store = UnifiedStore.open(file);
      let same: boolean;
      try {
        same = store.digest() === digest;
      } finally {
        store.close();
      }
      if (!same)
        throw new MigrationRefused(
          "STORE_DIVERGED",
          `${file}이 이미 있고 원본에서 만든 결과와 달라요. 이미 저장소가 정본이므로 덮어쓰지 않아요. --verify로 차이를 확인하세요.`,
        );
      p.report.result = "unchanged";
      return p.report;
    }
    p.report.backup = await backup(options, (options.now ?? (() => new Date()))());
    // Last check before the switch: nobody started writing, and the sources are what was built.
    refuseWriters(await liveWriters(options, scratch));
    const again = await readSources(options, await mkdtemp(path.join(scratch, "recheck-")));
    if (again.digest !== p.sources.digest)
      throw new MigrationRefused("SOURCES_CHANGED", "마이그레이션 중에 원본이 바뀌었어요. 쓰는 프로세스를 모두 종료한 뒤 다시 실행해주세요.");
    const staged = `${file}.migrating`;
    await rm(staged, { force: true });
    await copyFile(built, staged);
    await rename(staged, file);
    p.report.result = "created";
    await stat(file);
    return p.report;
  } finally {
    writeLock?.release();
    if (lock && "release" in lock) lock.release();
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}
