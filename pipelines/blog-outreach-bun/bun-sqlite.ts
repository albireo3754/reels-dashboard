/** The bun:sqlite driver behind the Db interface: the only Bun-specific file of the outreach records. */
import { Database } from "bun:sqlite";
import { type Db, type Param, migrate, preparePrivateFile } from "./db";

class BunDb implements Db {
  constructor(private readonly db: Database) {}
  exec(sql: string) {
    this.db.run(sql);
  }
  run(sql: string, ...params: Param[]) {
    return this.db.query(sql).run(...params).changes;
  }
  get<T>(sql: string, ...params: Param[]) {
    return (this.db.query(sql).get(...params) ?? undefined) as T | undefined;
  }
  all<T>(sql: string, ...params: Param[]) {
    return this.db.query(sql).all(...params) as T[];
  }
  close() {
    this.db.close();
  }
}

/** Python's connect(): waits up to 10 s for a lock, enforces foreign keys, applies missing migrations. */
export function openDb(file: string): Db {
  preparePrivateFile(file);
  const db = new Database(file);
  try {
    db.run("PRAGMA busy_timeout = 10000");
    db.run("PRAGMA foreign_keys = ON");
    const wrapped = new BunDb(db);
    migrate(wrapped);
    return wrapped;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Python's connect_readonly(): a missing file is an error, and nothing can be written. */
export function openReadonly(file: string): Db {
  const db = new Database(file, { readonly: true });
  db.run("PRAGMA busy_timeout = 10000");
  return new BunDb(db);
}
