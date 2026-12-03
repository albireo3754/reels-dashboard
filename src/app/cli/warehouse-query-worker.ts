import { fork } from "node:child_process";
import {
  readOnly,
  executeQuery,
  searchWarehouse,
  WarehouseError,
  MAX_RESULT_BYTES,
  type SearchOptions,
} from "../../shared/lib/warehouse";
export type WorkerRequest =
  | { dbPath: string; kind: "query"; sql: string; limit: number }
  | { dbPath: string; kind: "search"; text: string; options: SearchOptions };
export const workerFlag = "--warehouse-query-worker";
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
export function workerMain() {
  if (!process.send) {
    process.exitCode = 2;
    return;
  }
  const watchdog = setTimeout(() => process.exit(10), 5000);
  watchdog.unref();
  process.once("message", (message: unknown) => {
    let db;
    try {
      const r = message as WorkerRequest;
      if (
        !r ||
        typeof r.dbPath !== "string" ||
        !["query", "search"].includes(r.kind)
      )
        throw new WarehouseError(
          "INVALID_WORKER_REQUEST",
          "Invalid query worker request.",
        );
      db = readOnly(r.dbPath, true);
      db.exec("PRAGMA hard_heap_limit=67108864");
      const data =
        r.kind === "query"
          ? executeQuery(db, r.sql, r.limit)
          : searchWarehouse(db, r.text, r.options);
      const response = { ok: true, data };
      if (Buffer.byteLength(JSON.stringify(response)) > MAX_RESULT_BYTES)
        throw new WarehouseError(
          "RESULT_TOO_LARGE",
          "Response exceeds 2 MiB.",
          11,
        );
      process.send!(response, () => process.exit(0));
    } catch (error) {
      const e =
        error instanceof WarehouseError
          ? error
          : new WarehouseError(
              "QUERY_FAILED",
              "Query could not be executed within warehouse constraints.",
              2,
              { detail: queryErrorDetail(error) },
            );
      process.send!(
        {
          ok: false,
          error: {
            code: e.code,
            message: e.message,
            exitCode: e.exitCode,
            details: e.details,
          },
        },
        () => process.exit(e.exitCode),
      );
    } finally {
      db?.close();
    }
  });
}
export function runWorker(
  script: string,
  request: WorkerRequest,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = fork(script, [workerFlag], {
      execPath: process.execPath,
      execArgv: [
        ...(script.endsWith(".ts") ? ["--import", "tsx"] : []),
        "--max-old-space-size=128",
      ],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: {
        ...env,
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      },
      serialization: "json",
    });
    let done = false,
      bytes = 0;
    const finish = (error?: Error, value?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      child.kill("SIGKILL");
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(
      () =>
        finish(
          new WarehouseError(
            "QUERY_TIMEOUT",
            "Warehouse query exceeded 5 seconds.",
            10,
          ),
        ),
      5000,
    );
    const abort = () =>
      finish(
        new WarehouseError(
          "QUERY_ABORTED",
          "Warehouse query was interrupted.",
          7,
        ),
      );
    signal?.addEventListener("abort", abort, { once: true });
    const count = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_RESULT_BYTES)
        finish(
          new WarehouseError(
            "RESULT_TOO_LARGE",
            "Worker output exceeds 2 MiB.",
            11,
          ),
        );
    };
    child.stdout?.on("data", count);
    child.stderr?.on("data", count);
    child.once("error", () =>
      finish(
        new WarehouseError(
          "QUERY_WORKER_FAILED",
          "Query worker could not start.",
          11,
        ),
      ),
    );
    child.once("exit", () => {
      if (!done)
        finish(
          new WarehouseError(
            "QUERY_WORKER_FAILED",
            "Query worker stopped without a response.",
            11,
          ),
        );
    });
    child.once("message", (response: any) => {
      count(Buffer.from(JSON.stringify(response)));
      if (done) return;
      if (response.ok) finish(undefined, response.data);
      else
        finish(
          new WarehouseError(
            response.error.code,
            response.error.message,
            response.error.exitCode,
            response.error.details,
          ),
        );
    });
    child.send(request, (error) => {
      if (error)
        finish(
          new WarehouseError(
            "QUERY_WORKER_FAILED",
            "Could not send query request.",
            11,
          ),
        );
    });
  });
}
