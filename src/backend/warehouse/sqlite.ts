import { existsSync, lstatSync } from "node:fs";
import { sqlite } from "../storage/sqlite";
import { fail, type DB, type Row } from "./types";
import { SCHEMA_VERSION } from "./schema";
export { sqlite };
export function readOnly(file: string, warehouse = false): DB {
  if (!existsSync(file))
    fail(
      warehouse ? "WAREHOUSE_MISSING" : "SOURCE_MISSING",
      warehouse
        ? "Run reels warehouse sync first."
        : "A configured source is missing.",
    );
  // A WAL source without pre-existing sidecars could create them even on a read-only open.
  if (existsSync(`${file}-wal`) && !existsSync(`${file}-shm`))
    fail(
      "SOURCE_SNAPSHOT_UNAVAILABLE",
      "Readable WAL and SHM sidecars are required.",
      "local_io",
    );
  if (!lstatSync(file).isFile())
    fail("UNSAFE_PATH", "A regular SQLite file is required.");
  const db = new (sqlite().DatabaseSync)(file, {
    readOnly: true,
    allowExtension: false,
  });
  try {
    db.exec(
      "PRAGMA query_only=ON; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA busy_timeout=250; BEGIN",
    );
    if (warehouse) {
      const current = version(db);
      if (current > SCHEMA_VERSION)
        fail(
          "SCHEMA_VERSION",
          "Warehouse schema is newer; update the CLI.",
          "mismatch",
        );
      if (current < SCHEMA_VERSION)
        fail(
          "SCHEMA_VERSION",
          "Warehouse schema is older; run reels warehouse sync.",
          "mismatch",
        );
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
export const version = (db: DB) =>
  Number(db.prepare("PRAGMA user_version").get()!.user_version);
export function insert(db: DB, table: string, row: Row, mode = "INSERT") {
  const keys = Object.keys(row);
  db.prepare(
    `${mode} INTO ${table} (${keys.map((k) => `"${k}"`).join(",")}) VALUES (${keys.map(() => "?").join(",")})`,
  ).run(...keys.map((k) => row[k] ?? null));
}
export const rows = (db: DB, table: string): Row[] =>
  db.prepare(`SELECT * FROM ${table}`).all();
export const meta = (db: DB, key: string) =>
  db.prepare("SELECT value FROM warehouse_meta WHERE key=?").get(key)?.value as
    | string
    | undefined;
export const setMeta = (db: DB, key: string, value: string) =>
  db
    .prepare("INSERT OR REPLACE INTO warehouse_meta VALUES (?,?)")
    .run(key, value);
