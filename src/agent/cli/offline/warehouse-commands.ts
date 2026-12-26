import fs from "node:fs";
import {
  catalog,
  ingestReference,
  limitValue,
  logDecision,
  logFailure,
  meta,
  plainCatalog,
  readOnly,
  SCHEMA_VERSION,
  searchIncludes,
  syncWarehouse,
  WarehouseError,
  type SourceOptions,
} from "../../../backend/warehouse";
import { CliError } from "../outcome";
import { localPath, readStdin, type CliIO } from "../tool-input";
import { shellArg } from "../tool-command";
import { eventField } from "./warehouse-options";
import type {
  IngestReferenceValues,
  LogDecisionValues,
  LogFailureValues,
  LookupFailureValues,
  QueryValues,
  SchemaValues,
  SearchValues,
  SyncValues,
} from "./warehouse-options";
import { runWorker } from "./warehouse-query-worker";

const INPUT_LIMIT = 2 * 1024 * 1024;

/** Reads JSON text from `--file` or stdin; both paths share the 2 MiB limit. */
async function readInputText(
  o: { file?: string },
  io: CliIO,
  label: string,
): Promise<string> {
  let text: string;
  if (o.file === "-")
    throw new CliError("USAGE", "--file takes a path. Write --stdin to read standard input.");
  if (o.file) {
    const file = localPath(o.file, "--file", io);
    if (fs.statSync(file).size > INPUT_LIMIT)
      throw new CliError("USAGE", `${label} exceeds 2 MiB.`);
    text = fs.readFileSync(file, "utf8");
  } else text = await readStdin(io);
  if (Buffer.byteLength(text) > INPUT_LIMIT)
    throw new CliError("USAGE", `${label} exceeds 2 MiB.`);
  return text;
}

function workerScript(io: CliIO): string {
  if (!io.script)
    throw new WarehouseError(
      "QUERY_WORKER_FAILED",
      "CLI script location is unavailable.",
      "local_io",
    );
  return io.script;
}

export function syncWarehouseCommand(
  o: SyncValues,
  io: CliIO,
  root: string,
  dbPath: string,
) {
  const sources: SourceOptions = {};
  for (const [flag, key] of [
    ["reels-db", "reelsDb"],
    ["lake-db", "lakeDb"],
    ["refs-dir", "refsDir"],
    ["claude-dir", "claudeDir"],
    ["codex-dir", "codexDir"],
    ["credits-file", "creditsFile"],
    ["agy-dir", "agyDir"],
  ] as const)
    if (o[flag]) sources[key] = localPath(o[flag]!, `--${flag}`, io);
  if (o["agent-runs-dir"])
    sources.agentRunsDirs = o["agent-runs-dir"].map((p) =>
      localPath(p, "--agent-runs-dir", io),
    );
  return syncWarehouse({ dbPath, profileRoot: root, ...sources });
}

export function schemaWarehouseCommand(o: SchemaValues, dbPath: string) {
  const db = readOnly(dbPath, true);
  try {
    const data = {
      buildId: meta(db, "build_id"),
      schemaVersion: SCHEMA_VERSION,
      ...catalog(db, o.table),
    };
    return {
      data,
      ...(o.plain ? { raw: plainCatalog(data) } : {}),
      ...(o.table
        ? {}
        : {
            smaller: [
              "reels warehouse schema --plain",
              ...(o.db ? [`--db ${shellArg(o.db)}`] : []),
            ].join(" "),
          }),
    };
  } finally {
    db.close();
  }
}

export async function queryWarehouseCommand(
  sql: string,
  o: QueryValues,
  io: CliIO,
  dbPath: string,
  signal: AbortSignal,
) {
  const data = await runWorker(
    workerScript(io),
    { dbPath, kind: "query", sql, limit: limitValue(o.limit) },
    io.env,
    signal,
  );
  return {
    data,
    ...(o.plain ? { raw: JSON.stringify(data, null, 2) } : {}),
  };
}

export function searchWarehouseCommand(
  text: string,
  o: SearchValues,
  io: CliIO,
  dbPath: string,
  signal: AbortSignal,
) {
  return runWorker(
    workerScript(io),
    {
      dbPath,
      kind: "search",
      text,
      options: {
        channel: o.channel,
        ownership: o.ownership,
        entityType: o["entity-type"],
        limit: limitValue(o.limit, 20, 100),
        include: searchIncludes(
          o.include === undefined
            ? []
            : o.include.split(",").map((v) => v.trim()),
        ),
      },
    },
    io.env,
    signal,
  );
}

export async function lookupFailureWarehouseCommand(
  o: LookupFailureValues,
  io: CliIO,
  dbPath: string,
  signal: AbortSignal,
) {
  const script = workerScript(io);
  const exitCode =
    o["exit-code"] === undefined ? undefined : Number(o["exit-code"]);
  if (
    o["exit-code"] !== undefined &&
    (!/^-?\d+$/.test(o["exit-code"]) || !Number.isSafeInteger(exitCode))
  )
    throw new CliError("USAGE", "--exit-code must be an integer.");
  return runWorker(
    script,
    {
      dbPath,
      kind: "lookup",
      text: o.message,
      options: {
        tool: o.tool,
        repo: o.repo,
        kind: o.kind,
        exitCode,
        limit: limitValue(o.limit, 10, 100),
      },
    },
    io.env,
    signal,
  );
}

export async function logWarehouseEventCommand(
  command: "log-decision" | "log-failure",
  o: LogDecisionValues | LogFailureValues,
  io: CliIO,
  dbPath: string,
) {
  let input: Record<string, unknown> = {};
  if (o.file || o.stdin) {
    if (o.file && o.stdin)
      throw new CliError("USAGE", "Choose --file or --stdin.");
    if (Object.keys(o).some((k) => !["db", "file", "stdin"].includes(k)))
      throw new CliError("USAGE", "Do not mix JSON input with event flags.");
    const text = await readInputText(o, io, "Input");
    try {
      input = JSON.parse(text);
    } catch {
      throw new CliError("INVALID_JSON", "Pass one JSON object.");
    }
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new CliError("INVALID_JSON", "Pass one JSON object.");
  } else {
    for (const [k, v] of Object.entries(o))
      if (k !== "db") input[eventField(k)] = v;
  }
  if (input.run_dir !== undefined) {
    if (
      typeof input.run_dir !== "string" ||
      !input.run_dir.trim() ||
      input.run_dir.includes("\0") ||
      /^[a-z][a-z0-9+.-]*:\/\//i.test(input.run_dir)
    )
      throw new CliError("USAGE", "run_dir must be a local directory path.");
    input.run_dir = localPath(input.run_dir, "run_dir", io);
  }
  return command === "log-decision"
    ? logDecision(dbPath, input)
    : logFailure(dbPath, input);
}

export async function ingestReferenceCommand(
  o: IngestReferenceValues,
  io: CliIO,
  dbPath: string,
) {
  if (Boolean(o.file) === Boolean(o.stdin))
    throw new CliError("USAGE", "Choose exactly one of --file or --stdin.");
  const text = await readInputText(o, io, "Reference input");
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new CliError(
      "INVALID_JSON",
      "Reference input must be one JSON object.",
    );
  }
  return ingestReference(dbPath, input);
}
