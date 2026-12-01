import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { open } from "node:fs/promises";

/**
 * Owner-only checks for the app profile, credentials and ledger files.
 *
 * A file the app hands to a paid provider, a token it reads back or a ledger it trusts
 * must be a regular file nobody else can read, write or replace. The check itself was
 * copied around (youtube/instagram credentials, the meeting credit ledger and lock,
 * the agent connection file, the imported-notes folder); these predicates are the one
 * place the rule lives so a call site cannot forget a part of it.
 */

/** True when this process is the file's owner (always true where the platform has no uid). */
export function ownedByCurrentUser(info: Stats): boolean {
  const uid = process.getuid?.();
  return uid === undefined || info.uid === uid;
}

/**
 * A regular file only the owner may read or write (`0600` at most), optionally at most
 * `maxBytes` long. `Stats` from `stat` describes the link target; from `lstat` a symbolic
 * link is not a file, so both kinds of caller get a link rejected.
 */
export function isPrivateFile(
  info: Stats,
  maxBytes = Number.POSITIVE_INFINITY,
): boolean {
  return (
    info.isFile() &&
    (info.mode & 0o077) === 0 &&
    info.size <= maxBytes &&
    ownedByCurrentUser(info)
  );
}

/** A directory only the owner may enter, list or write (`0700` at most). */
export function isPrivateDirectory(info: Stats): boolean {
  return info.isDirectory() && (info.mode & 0o077) === 0 && ownedByCurrentUser(info);
}

/**
 * Read an owner-only text file without following a symbolic link and without blocking on
 * a FIFO. The handle is checked after `open`, so the path cannot be swapped for a readable
 * file between the check and the read. Errors carry no message the caller may show; each
 * call site keeps its own user-facing text.
 */
export async function readPrivateFile(
  file: string,
  maxBytes: number,
): Promise<string> {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!isPrivateFile(await handle.stat(), maxBytes))
      throw new Error("private file check failed");
    const text = await handle.readFile("utf8");
    if (Buffer.byteLength(text) > maxBytes)
      throw new Error("private file check failed");
    return text;
  } finally {
    await handle.close();
  }
}
