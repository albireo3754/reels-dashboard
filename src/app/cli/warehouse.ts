import fs from "node:fs";
import { parseArgs } from "node:util";
import {
  resolveDbPath,
  syncWarehouse,
  statusWarehouse,
  readOnly,
  catalog,
  plainCatalog,
  SCHEMA_VERSION,
  meta,
  ingestReference,
  WarehouseError,
  limitValue,
  type SourceOptions,
  safeWarehouseErrorDetail,
  searchIncludes,
} from "../../shared/lib/warehouse";
import {
  localPath,
  parseOptions,
  readStdin,
  wantsHelp,
  type CliIO,
} from "./tool-command";
import { CliError } from "./outcome";
import { runWorker } from "./warehouse-query-worker";
export const warehouseOptions = {
  db: { type: "string" },
  "reels-db": { type: "string" },
  "lake-db": { type: "string" },
  "refs-dir": { type: "string" },
  "claude-dir": { type: "string" },
  "codex-dir": { type: "string" },
  "credits-file": { type: "string" },
  table: { type: "string" },
  limit: { type: "string" },
  channel: { type: "string" },
  ownership: { type: "string" },
  "entity-type": { type: "string" },
  file: { type: "string" },
  stdin: { type: "boolean" },
  plain: { type: "boolean" },
  include: { type: "string" },
} as const;
export const warehouseWords = [
  "sync",
  "status",
  "schema",
  "query",
  "search",
  "ingest-ref",
  ...Object.keys(warehouseOptions).map((k) => `--${k}`),
  "--help",
];
export const warehouseUsage =
  "reels warehouse <sync|status|schema|query|search|ingest-ref> [--db PATH]";
export const warehouseHelp = `Usage: ${warehouseUsage}
Works without the app or MCP. Sources are read-only; warehouse and journal are private.
 sync [--reels-db PATH] [--lake-db PATH] [--refs-dir DIR] [--claude-dir DIR] [--codex-dir DIR] [--credits-file PATH]
 status
 schema [--table NAME] [--plain]
 query "SELECT ..." [--limit 100] [--plain]
 search "TEXT" [--channel reels|blog|naver-clip|youtube|card-news|project] [--ownership owned|reference] [--entity-type owned_project|owned_reel|owned_blog|reference_reel|reference_blog|review_note] [--limit 20] [--include metadata,metrics,cost]
 ingest-ref (--file JSON | --stdin)
DB: --db > REELS_WAREHOUSE_PATH > profile/warehouse.sqlite. Query/search: 5 seconds, 2 MiB.
query --plain prints pretty JSON. Search defaults to lightweight hits; --include adds details.
Sources: flags > private config > previous successful sync > profile reels.sqlite.
Before analysis, check status coverage.limits for collection and attribution gaps.
Example: reels warehouse schema --plain
See reels help agent warehouse and docs/warehouse.md.`;
export async function warehouseCommand(
  args: string[],
  { root, io }: { root: string; io: CliIO },
  scope: { readOnly?: boolean; signal?: AbortSignal },
) {
  if (wantsHelp(args, warehouseOptions))
    return { data: { help: warehouseHelp } };
  const [command, ...rest] = args;
  scope.readOnly = ["status", "schema", "query", "search"].includes(command);
  try {
    let positional: string | undefined;
    let optionArgs = rest;
    if (["query", "search"].includes(command)) {
      try {
        const parsed = parseArgs({
          args: rest,
          options: warehouseOptions,
          allowPositionals: true,
          tokens: true,
        });
        if (parsed.positionals.length !== 1) throw new Error();
        positional = parsed.positionals[0];
        const positions = new Set(
          parsed.tokens
            .filter(
              (t) => t.kind === "positional" || t.kind === "option-terminator",
            )
            .map((t) => t.index),
        );
        optionArgs = rest.filter((_, i) => !positions.has(i));
      } catch {
        throw new CliError(
          "USAGE",
          "Pass one query or search text and valid options.",
        );
      }
    }
    const o = parseOptions(optionArgs, warehouseOptions, warehouseUsage);
    const permitted: Record<string, string[]> = {
      sync: [
        "reels-db",
        "lake-db",
        "refs-dir",
        "claude-dir",
        "codex-dir",
        "credits-file",
      ],
      status: [],
      schema: ["table", "plain"],
      query: ["limit", "plain"],
      search: ["channel", "ownership", "entity-type", "limit", "include"],
      "ingest-ref": ["file", "stdin"],
    };
    if (
      !permitted[command] ||
      Object.keys(o).some((k) => k !== "db" && !permitted[command].includes(k))
    )
      throw new CliError("USAGE", "Invalid warehouse command or option.", {
        usage: warehouseUsage,
      });
    const selected = o.db ?? io.env.REELS_WAREHOUSE_PATH;
    const dbPath = resolveDbPath(
      root,
      selected ? localPath(selected, "--db", io) : undefined,
      {},
      root,
    );
    if (command === "sync") {
      const sources: SourceOptions = {};
      for (const [flag, key] of [
        ["reels-db", "reelsDb"],
        ["lake-db", "lakeDb"],
        ["refs-dir", "refsDir"],
        ["claude-dir", "claudeDir"],
        ["codex-dir", "codexDir"],
        ["credits-file", "creditsFile"],
      ] as const)
        if (o[flag]) sources[key] = localPath(o[flag]!, `--${flag}`, io);
      return { data: syncWarehouse({ dbPath, profileRoot: root, ...sources }) };
    }
    if (command === "status") return { data: statusWarehouse(dbPath) };
    if (command === "schema") {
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
        };
      } finally {
        db.close();
      }
    }
    if (command === "query" || command === "search") {
      if (!positional)
        throw new CliError("USAGE", "A query or search text is required.");
      if (!io.script)
        throw new WarehouseError(
          "QUERY_WORKER_FAILED",
          "CLI script location is unavailable.",
          11,
        );
      const data = await runWorker(
        io.script,
        command === "query"
          ? {
              dbPath,
              kind: "query",
              sql: positional,
              limit: limitValue(o.limit),
            }
          : {
              dbPath,
              kind: "search",
              text: positional,
              options: {
                channel: o.channel,
                ownership: o.ownership,
                entityType: o["entity-type"],
                limit: limitValue(o.limit, 20, 100),
                include: searchIncludes(o.include === undefined ? [] : o.include.split(",").map((v) => v.trim())),
              },
            },
        io.env,
        scope.signal,
      );
      return {
        data,
        ...(o.plain ? { raw: JSON.stringify(data, null, 2) } : {}),
      };
    }
    if (Boolean(o.file) === Boolean(o.stdin))
      throw new CliError("USAGE", "Choose exactly one of --file or --stdin.");
    let text: string;
    if (o.file) {
      const file = localPath(o.file, "--file", io);
      if (fs.statSync(file).size > 2 * 1024 * 1024)
        throw new CliError("USAGE", "Reference input exceeds 2 MiB.");
      text = fs.readFileSync(file, "utf8");
    } else text = await readStdin(io);
    if (Buffer.byteLength(text) > 2 * 1024 * 1024)
      throw new CliError("USAGE", "Reference input exceeds 2 MiB.");
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      throw new CliError(
        "INVALID_JSON",
        "Reference input must be one JSON object.",
      );
    }
    return { data: await ingestReference(dbPath, input) };
  } catch (error) {
    if (error instanceof CliError) throw error;
    if (error instanceof WarehouseError)
      throw new CliError(error.code, error.message, {
        exitCode: error.exitCode,
        retry: error.exitCode === 6 ? "wait" : "inspect_first",
        writeOutcome: error.details?.durable
          ? "applied"
          : scope.readOnly
            ? "none"
            : "not_applied",
        ...error.details,
      });
    throw new CliError(
      "WAREHOUSE_IO",
      "Warehouse operation failed; previous complete data is preserved. Inspect source formats and access.",
      { exitCode: 11, writeOutcome: scope.readOnly ? "none" : "not_applied",
        phase: command, detail: safeWarehouseErrorDetail(error) },
    );
  }
}
