import { fork } from "node:child_process";
import {
  readOnly,
  executeQuery,
  searchWarehouse,
  lookupFailure,
  WarehouseError,
  MAX_RESULT_BYTES,
  queryErrorDetail,
  type SearchOptions,
  type FailureLookupOptions,
} from "../../../backend/warehouse";
export type WorkerRequest =
  | { dbPath: string; kind: "query"; sql: string; limit: number }
  | { dbPath: string; kind: "search"; text: string; options: SearchOptions }
  | {
      dbPath: string;
      kind: "lookup";
      text: string;
      options: FailureLookupOptions;
    };
export const workerFlag = "--warehouse-query-worker";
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
        !["query", "search", "lookup"].includes(r.kind)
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
          : r.kind === "lookup"
            ? lookupFailure(db, r.text, r.options)
            : searchWarehouse(db, r.text, r.options);
      const response = { ok: true, data };
      if (Buffer.byteLength(JSON.stringify(response)) > MAX_RESULT_BYTES)
        throw new WarehouseError(
          "RESULT_TOO_LARGE",
          r.kind === "search"
            ? "Response exceeds 2 MiB. Remove --include or reduce --limit."
            : "Response exceeds 2 MiB. Reduce --limit.",
          "local_io",
        );
      process.send!(response, () => process.exit(0));
    } catch (error) {
      const e =
        error instanceof WarehouseError
          ? error
          : new WarehouseError(
              "QUERY_FAILED",
              "Query could not be executed within warehouse constraints.",
              "invalid",
              { detail: queryErrorDetail(error) },
            );
      process.send!(
        {
          ok: false,
          error: {
            code: e.code,
            message: e.message,
            kind: e.kind,
            details: e.details,
          },
        },
        // The parent reads the message, never this code.
        () => process.exit(1),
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
            "timeout",
          ),
        ),
      5000,
    );
    const abort = () =>
      finish(
        new WarehouseError(
          "QUERY_ABORTED",
          "Warehouse query was interrupted.",
          "uncertain",
        ),
      );
    signal?.addEventListener("abort", abort, { once: true });
    const count = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_RESULT_BYTES)
        finish(
          new WarehouseError(
            "RESULT_TOO_LARGE",
            request.kind === "search"
              ? "Worker output exceeds 2 MiB. Remove --include or reduce --limit."
              : "Worker output exceeds 2 MiB. Reduce --limit.",
            "local_io",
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
          "local_io",
        ),
      ),
    );
    child.once("exit", () => {
      if (!done)
        finish(
          new WarehouseError(
            "QUERY_WORKER_FAILED",
            "Query worker stopped without a response.",
            "local_io",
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
            response.error.kind,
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
            "local_io",
          ),
        );
    });
  });
}
