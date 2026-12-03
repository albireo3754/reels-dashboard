// Screen-lock detection: instructions only run while the Mac is unlocked.
import os from "node:os";
import { execText, type Exec } from "./exec";

export interface LockState {
  locked: boolean;
  /** false when the state could not be read; treated as locked. */
  known: boolean;
}

/** Reads the console session from the IORegistry without user data:
 * locked when the console is locked, our session is not on the console,
 * login is not finished, or the screen is locked. Unknown counts as locked. */
export function interpretConsole(
  users: unknown,
  consoleLocked: boolean | null,
  uid: number,
): LockState {
  if (!Array.isArray(users)) return { locked: true, known: false };
  const mine = users.find(
    (u) =>
      u &&
      typeof u === "object" &&
      (u as Record<string, unknown>).kCGSSessionUserIDKey === uid,
  ) as Record<string, unknown> | undefined;
  if (!mine) return { locked: true, known: true };
  const locked =
    consoleLocked === true ||
    mine.kCGSSessionOnConsoleKey !== true ||
    mine.kCGSessionLoginDoneKey === false ||
    mine.CGSSessionScreenIsLocked === true;
  return { locked, known: true };
}

export async function detectScreenLock(
  exec: Exec = execText,
  uid = os.userInfo().uid,
): Promise<LockState> {
  try {
    const { stdout: plist } = await exec(
      "/usr/sbin/ioreg",
      ["-n", "Root", "-d1", "-a"],
      {
        timeoutMs: 5000,
      },
    );
    const { stdout: usersJson } = await exec(
      "/usr/bin/plutil",
      ["-extract", "IOConsoleUsers", "json", "-o", "-", "-"],
      { timeoutMs: 5000, input: plist },
    );
    let consoleLocked: boolean | null = null;
    try {
      const { stdout } = await exec(
        "/usr/bin/plutil",
        ["-extract", "IOConsoleLocked", "raw", "-o", "-", "-"],
        { timeoutMs: 5000, input: plist },
      );
      consoleLocked =
        stdout.trim() === "true"
          ? true
          : stdout.trim() === "false"
            ? false
            : null;
    } catch {
      consoleLocked = null;
    }
    return interpretConsole(JSON.parse(usersJson), consoleLocked, uid);
  } catch {
    return { locked: true, known: false };
  }
}
