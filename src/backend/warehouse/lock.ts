import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { fail } from "./types";
import { noLinks } from "./paths";
export function lock(db: string) {
  const file = `${db}.lock`,
    nonce = randomUUID();
  noLinks(file);
  let fd: number;
  try {
    fd = fs.openSync(file, "wx", 0o600);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    const stat = fs.lstatSync(file);
    let owner: { pid: number };
    try {
      owner = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return fail(
        "WAREHOUSE_BUSY",
        "Unverifiable writer lock; inspect it before retrying.",
        "busy",
      );
    }
    if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0)
      fail("WAREHOUSE_BUSY", "Unverifiable writer lock.", "busy");
    try {
      process.kill(owner.pid, 0);
      return fail(
        "WAREHOUSE_BUSY",
        "Another writer owns the warehouse lock.",
        "busy",
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
    // Never reclaim a live/reused PID; compare inode before removing a dead owner's lock.
    if (fs.lstatSync(file).ino !== stat.ino)
      fail("WAREHOUSE_BUSY", "Writer lock changed.", "busy");
    fs.unlinkSync(file);
    fd = fs.openSync(file, "wx", 0o600);
  }
  fs.writeFileSync(
    fd,
    JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      nonce,
    }),
  );
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  return () => {
    try {
      if (JSON.parse(fs.readFileSync(file, "utf8")).nonce === nonce)
        fs.unlinkSync(file);
    } catch {
      /* preserve a replacement lock */
    }
  };
}
