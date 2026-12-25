/** Only SQL diagnostics, never filesystem errors or stack traces, cross IPC. */
export function queryErrorDetail(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const identifier = (value: string) =>
    /^[\p{L}\p{N}_ .()+,*=-]+$/u.test(value) ? value : "[redacted]";
  const missing = message.match(/^(no such (?:column|table|function)): (.+)$/);
  if (missing) return `${missing[1]}: ${identifier(missing[2])}`.slice(0, 200);
  const near = message.match(/^near "(.*)": syntax error$/);
  if (near) return `near "${identifier(near[1])}": syntax error`.slice(0, 200);
  if (
    /^(incomplete input|ambiguous column name: [a-zA-Z0-9_. ]+|misuse of aggregate function [a-zA-Z0-9_]+\(\)|SELECTs to the left and right of UNION ALL do not have the same number of result columns)$/.test(
      message,
    )
  )
    return message.slice(0, 200);
  return "SQL could not be prepared or executed within query limits.";
}
/** Error messages can contain source bodies and paths. Only known shapes escape. */
export function safeWarehouseErrorDetail(
  error: unknown,
  catalogTargets: ReadonlySet<string> = new Set(),
): string {
  const e = error as { name?: unknown; message?: unknown; code?: unknown } | null;
  if (typeof e?.code === "string" &&
      /^(ENOENT|EACCES|EPERM|EISDIR|ENOTDIR|ENOSPC|EROFS|EMFILE|ENFILE|EIO|EEXIST|ENOTEMPTY|EBUSY|ELOOP|ENAMETOOLONG)$/.test(e.code))
    return `fs:${e.code}`;
  if (e?.name === "SyntaxError" || e?.name === "ZodError") return e.name;
  const constraint = typeof e?.message === "string"
    ? e.message.match(/^(NOT NULL|UNIQUE|CHECK|FOREIGN KEY) constraint failed(?:: ([a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*))?$/)
    : null;
  if (constraint && (!constraint[2] || catalogTargets.has(constraint[2])))
    return constraint[0];
  return typeof e?.name === "string" && [
    "Error", "TypeError", "RangeError", "ReferenceError", "URIError", "EvalError", "AggregateError", "SqliteError",
  ].includes(e.name)
    ? e.name : "Error";
}
