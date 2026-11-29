/**
 * One Aside browser profile serves both the outreach run and neighbor-sync. A lock file next to the DB
 * keeps them from driving it at the same time: outreach skips its slot while the lock is held, and
 * neighbor-sync waits for it. A lock whose process is gone, or older than STALE_MS, is taken over.
 */
import { randomUUID } from "node:crypto";
import { linkSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isoSeconds } from "./db";

/** Longer than either holder can run: neighbor-sync 2 × 30 min, outreach 3 posts × (15 + 5) min. */
export const STALE_MS = 2 * 60 * 60_000;
const POLL_MS = 15_000;

type Clock = { dbFile: string; now(): number; sleep(ms: number): Promise<void> };
export type AsideLock = { release(): void };
export type Busy = { holder: string };

export const lockFile = (deps: { dbFile: string }) => path.join(path.dirname(deps.dbFile), "aside-profile.lock");

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readLock(file: string) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** Takes the lock now, or names who holds it. */
export function tryAsideLock(deps: Clock, owner: string): AsideLock | Busy {
  const file = lockFile(deps);
  const content = JSON.stringify({ owner, pid: process.pid, at: isoSeconds(deps.now()), id: randomUUID() });
  for (let attempt = 0; attempt < 3; attempt++) {
    // Written whole, then linked: link fails if the lock exists, so no one reads a half-written lock.
    const temp = `${file}.${process.pid}.${randomUUID()}`;
    writeFileSync(temp, content, { mode: 0o600 });
    try {
      linkSync(temp, file);
      return {
        release() {
          if (readLock(file) === content) unlinkSync(file);
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      unlinkSync(temp);
    }
    const seen = readLock(file);
    if (seen === null) continue;
    let held: { owner?: unknown; pid?: unknown; at?: unknown } = {};
    try {
      held = JSON.parse(seen);
    } catch {
      // A lock is always written whole, so unreadable content is debris.
    }
    const fresh = typeof held.pid === "number" && alive(held.pid) && typeof held.at === "string" && Date.parse(held.at) > deps.now() - STALE_MS;
    if (fresh) return { holder: String(held.owner) };
    if (readLock(file) === seen) unlinkSync(file);
  }
  return { holder: "unknown" };
}

/** Polls for the lock until waitMs has passed. */
export async function waitAsideLock(deps: Clock, owner: string, waitMs: number): Promise<AsideLock | Busy> {
  const until = deps.now() + waitMs;
  for (;;) {
    const lock = tryAsideLock(deps, owner);
    if ("release" in lock || deps.now() >= until) return lock;
    await deps.sleep(POLL_MS);
  }
}
