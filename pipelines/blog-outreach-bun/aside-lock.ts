/**
 * One Aside browser profile serves outreach, neighbor-sync and the scripts outside this repository. The rules
 * (queue, claims, takeover, log) live once in the shared helper, aside_lock.py; here the caller only keeps the
 * guard file open. The Aside child inherits it, so the profile stays taken until that child ends even if this
 * process is killed.
 */
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const HELPER = path.join(homedir(), "OpenBot/Shared/blog-outreach/aside_lock.py");
const POLL_MS = 1000;

type Clock = { dbFile: string; now(): number; sleep(ms: number): Promise<void> };
export type AsideLock = { release(): void };
export type Busy = { holder: string; ticket?: string };

export const lockFile = (deps: { dbFile: string }) => path.join(path.dirname(deps.dbFile), "aside-profile.lock");

const guards = new Set<number>();
/** Descriptors an Aside child must inherit. */
export const heldGuards = () => [...guards];

function take(file: string, owner: string, waitMs: number, ticket = ""): AsideLock | Busy {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(`${file}.guard`, "a+", 0o600);
  const step = (...args: string[]) => {
    const proc = spawnSync("python3", ["-I", HELPER, "_bridge", file, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe", fd] });
    if (proc.status !== 0) throw proc.error ?? new Error(`aside_lock: ${proc.stderr || proc.status}`);
    return proc.stdout;
  };
  let taken = false;
  try {
    const [content, holder, next] = JSON.parse(step("take", owner, String(Math.max(0, waitMs) / 1000), ticket)) as [string | null, string, string | null];
    if (content === null) return { holder: String(holder), ticket: next ?? undefined };
    taken = true;
    guards.add(fd);
    return {
      release() {
        if (!guards.delete(fd)) return;
        try {
          step("release", content);
        } catch {
          // Closing the guard below frees the profile; the next owner replaces the leftover file.
        } finally {
          closeSync(fd);
        }
      },
    };
  } finally {
    if (!taken) closeSync(fd);
  }
}

/** While the named owner is alive there is no need to ask the helper again. */
function heldBy(file: string) {
  try {
    const held = JSON.parse(readFileSync(file, "utf8")) as { owner: unknown; pid: number };
    process.kill(held.pid, 0);
    return String(held.owner);
  } catch {
    return null;
  }
}

/** Takes the lock now, or names who holds it or is next in line. */
export const tryAsideLock = (deps: Clock, owner: string) => take(lockFile(deps), owner, 0);

/** Queues, then takes the lock in turn; gives up after waitMs. */
export async function waitAsideLock(deps: Clock, owner: string, waitMs: number): Promise<AsideLock | Busy> {
  const file = lockFile(deps);
  const until = deps.now() + waitMs;
  let lock = take(file, owner, waitMs);
  for (let round = 1; !("release" in lock) && deps.now() < until; round++) {
    await deps.sleep(POLL_MS);
    const holder = deps.now() < until && heldBy(file); // the last try goes to the helper, which leaves the line
    // The helper also notices a reused pid, so it is asked now and then even when the pid answers.
    lock = holder && round % 60 ? { holder, ticket: lock.ticket } : take(file, owner, until - deps.now(), lock.ticket);
  }
  return lock;
}
