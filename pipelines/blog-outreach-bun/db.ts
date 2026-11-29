/** Location and opening rules of the outreach database, shared by every driver (same as db.py). */
import { closeSync, mkdirSync, openSync, constants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { migrations } from "./migrations";

/** Positional `?` parameters only: named parameters differ between SQLite drivers. */
export type Param = string | number | bigint | boolean | null | Uint8Array;
export type Row = Record<string, unknown>;

/** The whole surface the outreach logic uses. A driver opens the file; see bun-sqlite.ts. */
export interface Db {
  /** One statement without parameters. */
  exec(sql: string): void;
  /** Returns the number of rows the statement changed. */
  run(sql: string, ...params: Param[]): number;
  get<T = Row>(sql: string, ...params: Param[]): T | undefined;
  all<T = Row>(sql: string, ...params: Param[]): T[];
  close(): void;
}

export type Env = Record<string, string | undefined>;

/** The clock behind every stored timestamp and the workflow's "now"; tests replace clock.now (Python's tests patch db.now). */
export const clock = { now: () => Date.now() };
/** strftime("%Y-%m-%dT%H:%M:%SZ") of an instant in ms: UTC, fractions dropped. */
export const isoSeconds = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
export const now = () => isoSeconds(clock.now());

/** Python's Path.expanduser for `~` and `~/…`. */
export function expandUser(value: string, env: Env = process.env) {
  if (value !== "~" && !value.startsWith("~/")) return value;
  return (env.HOME || homedir()) + value.slice(1);
}

/** str(pathlib.Path(value)): repeated slashes, `.` parts and a trailing slash go; `..` stays. */
export function pyPath(value: string) {
  const absolute = value.startsWith("/");
  const lead = absolute ? (/^\/\/(?!\/)/.test(value) ? "//" : "/") : "";
  const parts = value.split("/").filter((part) => part !== "" && part !== ".");
  const joined = lead + parts.join("/");
  return joined || ".";
}

export function profilePath(env: Env = process.env) {
  return pyPath(expandUser(env.REELS_USER_DATA || path.join(env.HOME || homedir(), "Library/Application Support/Reels Dashboard"), env));
}

/** --db, then REELS_OUTREACH_DB, then <profile>/blog-outreach/outreach.sqlite. Empty values fall through. */
export function dbPath(value: string | undefined, env: Env = process.env) {
  return pyPath(expandUser(value || env.REELS_OUTREACH_DB || profilePath(env) + "/blog-outreach/outreach.sqlite", env));
}

/** Path.mkdir(parents=True, mode=0o700) and os.open(0o600): only the new folder and file are private; existing ones keep their mode. */
export function preparePrivateFile(file: string) {
  const folder = path.dirname(file);
  mkdirSync(path.dirname(folder), { recursive: true });
  try {
    mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  closeSync(openSync(file, constants.O_CREAT | constants.O_RDWR, 0o600));
}

export function transaction<T>(db: Db, body: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = body();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Splits a migration the way db.py does: drop lines starting with --, then split on ;. */
export function statements(sql: string) {
  return sql
    .split(/\r\n|\r|\n/)
    .filter((line) => !line.startsWith("--"))
    .join("\n")
    .split(";")
    .filter((statement) => statement.trim());
}

/** Applies the missing versions in one transaction; schema_migrations is the same table Python writes. */
export function migrate(db: Db) {
  transaction(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    const applied = new Set(db.all<{ version: number }>("SELECT version FROM schema_migrations").map((row) => row.version));
    for (const migration of [...migrations].sort((a, b) => a.name.localeCompare(b.name))) {
      if (applied.has(migration.version)) continue;
      for (const statement of statements(migration.sql)) db.exec(statement);
      db.run("INSERT INTO schema_migrations VALUES (?, ?)", migration.version, now());
    }
  });
}
