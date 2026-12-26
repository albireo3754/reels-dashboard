import { fail, type DB } from "./types";
import { meta } from "./sqlite";
export const MAX_RESULT_BYTES = 2 * 1024 * 1024;
export function limitValue(value: unknown, fallback = 100, max = 1000) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max)
    fail("INVALID_LIMIT", `Limit must be an integer from 1 to ${max}.`);
  return n;
}
type Token = {
  value: string;
  kind: "word" | "string" | "symbol";
  start: number;
  end: number;
};
export function lex(sql: string): Token[] {
  const result: Token[] = [];
  let i = 0;
  while (i < sql.length) {
    const start = i,
      c = sql[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (sql.startsWith("--", i)) {
      i = sql.indexOf("\n", i);
      if (i < 0) break;
      continue;
    }
    if (sql.startsWith("/*", i)) {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) fail("QUERY_UNSUPPORTED", "Unterminated SQL comment.");
      i = end + 2;
      continue;
    }
    if (["'", '"', "`", "["].includes(c)) {
      const close = c === "[" ? "]" : c;
      let value = "";
      i++;
      let closed = false;
      while (i < sql.length) {
        if (sql[i] === close) {
          if (c !== "[" && sql[i + 1] === close) {
            value += close;
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        value += sql[i++];
      }
      if (!closed) fail("QUERY_UNSUPPORTED", "Unterminated SQL literal.");
      result.push({
        value,
        kind: c === "'" ? "string" : "word",
        start,
        end: i,
      });
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      i++;
      while (i < sql.length && /[\w$]/.test(sql[i])) i++;
      result.push({
        value: sql.slice(start, i).toLowerCase(),
        kind: "word",
        start,
        end: i,
      });
      continue;
    }
    if (/\d/.test(c)) {
      i++;
      while (i < sql.length && /[\d.eE]/.test(sql[i])) i++;
      result.push({
        value: sql.slice(start, i),
        kind: "symbol",
        start,
        end: i,
      });
      continue;
    }
    if (!"(),.;*+-/%=<>!|&~?:".includes(c))
      fail("QUERY_UNSUPPORTED", "Unsupported SQL token.");
    result.push({ value: c, kind: "symbol", start, end: ++i });
  }
  return result;
}
export function validateQuery(sql: string, db: DB) {
  if (
    typeof sql !== "string" ||
    sql.includes("\0") ||
    Buffer.byteLength(sql) > 65536
  )
    fail("QUERY_UNSUPPORTED", "SQL must be a single query under 64 KiB.");
  const t = lex(sql);
  if (!t.length || !["select", "with"].includes(t[0].value.toLowerCase()))
    fail("QUERY_UNSUPPORTED", "Only SELECT or WITH queries are supported.");
  if (t.at(-1)?.value === ";") {
    sql = sql.slice(0, t.at(-1)!.start);
    t.pop();
  }
  if (t.some((x) => x.kind !== "string" && x.value === ";"))
    fail("QUERY_UNSUPPORTED", "Multiple statements are not supported.");
  const denied = new Set([
    "insert",
    "update",
    "delete",
    "replace",
    "drop",
    "alter",
    "create",
    "pragma",
    "attach",
    "detach",
    "vacuum",
    "begin",
    "commit",
    "rollback",
    "reindex",
    "analyze",
    "load_extension",
    "readfile",
    "writefile",
    "fts3_tokenizer",
    "dbstat",
  ]);
  const allowed = new Set(
    db
      .prepare("SELECT table_name FROM agents_tables")
      .all()
      .map((r) => String(r.table_name).toLowerCase()),
  );
  const hidden = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')")
      .all()
      .map((r) => String(r.name).toLowerCase())
      .filter((n) => !allowed.has(n)),
  );
  for (const x of t)
    if (x.kind === "word") {
      const word = x.value.toLowerCase();
      if (
        denied.has(word) ||
        word.startsWith("pragma_") ||
        word.startsWith("sqlite_") ||
        hidden.has(word) ||
        word === "temp"
      )
        fail(
          "QUERY_UNSUPPORTED",
          "SQL references a disallowed operation or object.",
        );
    }
  // Table position parser. Nested subqueries/CTEs are visited by the same depth walk.
  const ctes = new Set<string>();
  if (t[0].value === "with")
    for (let i = 1; i < t.length - 1; i++) {
      if (t[i].kind !== "word") continue;
      let j = i + 1;
      if (t[j]?.value === "(") {
        let depth = 1;
        j++;
        while (j < t.length && depth) {
          if (t[j].value === "(") depth++;
          if (t[j].value === ")") depth--;
          j++;
        }
      }
      if (
        t[j]?.value === "as" &&
        (t[j + 1]?.value === "(" ||
          t[j + 1]?.value === "materialized" ||
          t[j + 1]?.value === "not")
      )
        ctes.add(t[i].value.toLowerCase());
    }
  let depth = 0;
  const fromDepth = new Set<number>();
  const checkTable = (i: number, tableDepth = depth): void => {
    if (t[i]?.value === "(") {
      if (["select", "with"].includes(t[i + 1]?.value.toLowerCase())) return;
      fromDepth.add(tableDepth + 1);
      checkTable(i + 1, tableDepth + 1);
      return;
    }
    if (t[i]?.kind !== "word")
      fail("QUERY_UNSUPPORTED", "Unsupported table reference.");
    let name = t[i].value.toLowerCase();
    if (t[i + 1]?.value === ".") {
      if (name !== "main")
        fail("QUERY_UNSUPPORTED", "Only main schema is accessible.");
      name = t[i + 2]?.value.toLowerCase();
      i += 2;
    }
    if (t[i + 1]?.value === "(")
      fail(
        "QUERY_UNSUPPORTED",
        "Table-valued functions are not catalog table reads.",
      );
    if (!allowed.has(name) && !ctes.has(name))
      fail("QUERY_UNSUPPORTED", "Table is not in the warehouse catalog.");
  };
  for (let i = 0; i < t.length; i++) {
    if (t[i].kind === "string") continue;
    const v = t[i].value.toLowerCase();
    if (v === "(") {
      depth++;
      continue;
    }
    if (v === ")") {
      fromDepth.delete(depth);
      depth--;
      continue;
    }
    if (
      [
        "where",
        "group",
        "order",
        "having",
        "limit",
        "union",
        "except",
        "intersect",
        "window",
      ].includes(v)
    )
      fromDepth.delete(depth);
    if (v === "from" || v === "join") {
      fromDepth.add(depth);
      checkTable(i + 1);
    }
    if (v === "," && fromDepth.has(depth)) checkTable(i + 1);
  }
  return sql;
}
export function jsonValue(value: unknown): unknown {
  if (typeof value === "bigint")
    return value > BigInt(Number.MAX_SAFE_INTEGER) ||
      value < BigInt(Number.MIN_SAFE_INTEGER)
      ? value.toString()
      : Number(value);
  if (value instanceof Uint8Array)
    return { encoding: "base64", data: Buffer.from(value).toString("base64") };
  return value;
}
/** Called only in the bounded query worker in the public CLI. */
export function executeQuery(db: DB, sql: string, limit = 100) {
  const start = Date.now(),
    cap = limitValue(limit),
    valid = validateQuery(sql, db);
  const stmt = db.prepare(
    `SELECT * FROM (\n${valid}\n) AS warehouse_query LIMIT :cap`,
  );
  stmt.setReadBigInts(true);
  const result: Record<string, unknown>[] = [],
    bigintColumns = new Set<string>();
  let bytes = 0,
    truncated = false;
  const columns = stmt.columns().map((c) => c.name);
  for (const row of stmt.iterate({ cap: cap + 1 })) {
    if (result.length === cap) {
      truncated = true;
      break;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = jsonValue(v);
      if (typeof v === "bigint" && typeof out[k] === "string")
        bigintColumns.add(k);
    }
    bytes += Buffer.byteLength(JSON.stringify(out));
    if (bytes > MAX_RESULT_BYTES)
      fail("RESULT_TOO_LARGE", "Query result exceeds 2 MiB.", "local_io");
    result.push(out);
  }
  return {
    columns,
    rows: result,
    rowCount: result.length,
    truncated,
    buildId: meta(db, "build_id"),
    elapsedMs: Date.now() - start,
    integerStringColumns: [...bigintColumns],
  };
}
