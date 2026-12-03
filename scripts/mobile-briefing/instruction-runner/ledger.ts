// The on-disk ledger: one folder per instruction, one dispatch lock, private files.
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { EndLevel, ErrorCode, FinalStatus } from "./shared";

type Phase = "claimed" | "launching" | "running" | "finished";
export interface Final {
  status: FinalStatus;
  summary: string | null;
  question: string | null;
  errorCode: ErrorCode | null;
}
export interface Ledger {
  schemaVersion: 1;
  id: string;
  attemptId: string;
  parentId?: string;
  sessionName: string;
  phase: Phase;
  target: string | null;
  endLevel: EndLevel | null;
  claimedAt: string;
  agentId: string | null;
  launchedAt: string | null;
  runningReported: boolean;
  idleSince: string | null;
  resultRequestedAt: string | null;
  final: Final | null;
  finalReported: boolean;
  finishedAt: string | null;
  /** Set once a final body was refused with 400 and replaced by a fixed failure. */
  fallback?: boolean;
  /** The agent's turn is over (see agentEnded); until then the entry holds a slot. */
  agentEnded?: boolean;
  /** Launch outcome unknown (response lost and the label lookup failed or was
   * ambiguous). Holds a slot without an agent id until exactly one labelled session
   * is found and has ended, or until the operator removes the entry. */
  launchUncertain?: boolean;
  /** The site refused a report for good (e.g. 409 after it marked the claim lost). */
  rejected?: { status: number; report: "running" | "final"; at: string };
}

/** Holds a slot: unreadable entries, launches not yet settled, and agents not yet ended. */
export const occupiesSlot = (e: Ledger | null) =>
  !e || (e.agentId ? !e.agentEnded : !e.final || e.launchUncertain === true);

function pidAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** One dispatching process per ledger. The lock file holds "<pid>:<uuid>".
 * Replacing a dead holder's lock happens only under a separate O_EXCL
 * ".takeover" file, so two processes cannot both take it over; the stale lock is
 * replaced by an atomic rename and read back. A lock that vanished is re-created
 * with O_EXCL only, never overwritten. */
export async function acquireDispatchLock(
  file: string,
  token: string,
  opts: {
    isAlive?: (pid: number) => boolean;
    afterStaleCheck?: () => Promise<void>;
    /** A dead process left the takeover file behind; it is left for the operator. */
    onStaleTakeover?: () => void;
  } = {},
): Promise<boolean> {
  const isAlive = opts.isAlive ?? pidAlive;
  const pidOf = (t: string) => Number(t.split(":")[0]);
  const read = (f: string) => readFile(f, "utf8").catch(() => null);
  const create = async () => {
    try {
      await writeFile(file, token, { mode: 0o600, flag: "wx" });
    } catch {
      return false;
    }
    return (await read(file)) === token;
  };
  if (await create()) return true;
  const seen = await read(file);
  if (seen === token) return true;
  if (seen !== null && isAlive(pidOf(seen))) return false;
  const mutex = file + ".takeover";
  try {
    await writeFile(mutex, token, { mode: 0o600, flag: "wx" });
  } catch {
    // Someone else is taking over. A takeover file of a dead process is NOT removed
    // here (removing by path could delete a new live one); the operator clears it.
    const m = await read(mutex);
    if (m !== null && !isAlive(pidOf(m))) opts.onStaleTakeover?.();
    return false;
  }
  try {
    await opts.afterStaleCheck?.();
    const current = await read(file);
    if (current === null) return await create();
    if (current === token) return true;
    if (isAlive(pidOf(current))) return false;
    const temp = file + "." + randomUUID() + ".tmp";
    await writeFile(temp, token, { mode: 0o600, flag: "wx" });
    await rename(temp, file);
    return (await read(file)) === token;
  } catch {
    return false;
  } finally {
    if ((await read(mutex)) === token) await unlink(mutex).catch(() => {});
  }
}

export async function ensurePrivateDir(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink())
    throw new Error("LEDGER_DIR_INVALID");
  await chmod(dir, 0o700);
}

/** Writes a 0600 file through a fresh temp file and rename. */
export async function writePrivateFile(file: string, data: string) {
  const temp = file + "." + randomUUID() + ".tmp";
  await writeFile(temp, data, { mode: 0o600, flag: "wx" });
  try {
    await chmod(temp, 0o600);
    await rename(temp, file);
  } catch (e) {
    await unlink(temp).catch(() => {});
    throw e;
  }
}

/** Same check the site applies to targets: project:<id> or an http(s) URL, no
 * whitespace or invisible characters. */
export function validTarget(target: unknown): string | null {
  if (typeof target !== "string" || !target || target.length > 2048)
    return null;
  if (
    /[\s\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Cs}\p{Co}\p{Cn}]/u.test(
      target,
    )
  )
    return null;
  if (target.startsWith("project:")) {
    const id = target.slice(8);
    return id && id.length <= 200 ? target : null;
  }
  if (!/^https?:\/\//.test(target)) return null;
  try {
    const u = new URL(target);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname
      ? target
      : null;
  } catch {
    return null;
  }
}
