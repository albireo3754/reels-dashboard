import type * as Sqlite from "node:sqlite";
import { chmodSync, lstatSync } from "node:fs";

let loaded: typeof Sqlite | undefined;

/**
 * `node:sqlite`, loaded on first use. Loading it prints an ExperimentalWarning on Node 22, which
 * would end up in every CLI and bridge stderr; that one warning is dropped, others pass through.
 * Loading lazily also keeps processes that never open a store from loading SQLite at all.
 */
/**
 * A database file and its WAL side files are as private as the rest of the profile (0600) instead of
 * the umask default: cards, drafts, workflow instructions and form answers live in them. The side
 * files take their mode from the database when SQLite creates them, so this runs before the first
 * write; a file an older build created at 0644 is tightened the next time it is opened.
 */
export function privateSqliteFile(file: string) {
  for (const name of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      const info = lstatSync(name);
      // Never follow a link out of the profile, and leave a directory to the open itself.
      if (info.isFile() && (info.mode & 0o777) !== 0o600) chmodSync(name, 0o600);
    } catch {
      // Not there yet: the side files appear on the first write.
    }
  }
}

export function sqlite(): typeof Sqlite {
  if (loaded) return loaded;
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning?.message;
    if (/SQLite is an experimental feature/.test(text ?? "")) return;
    return (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    loaded = process.getBuiltinModule("node:sqlite") as typeof Sqlite;
  } finally {
    process.emitWarning = emit;
  }
  return loaded;
}
