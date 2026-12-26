import { parseArgs } from "node:util";
import { resolveDbPath, statusWarehouse } from "../../../backend/warehouse";
import { CliError } from "../outcome";
import { localPath, wantsHelp, type CliIO } from "../tool-command";
import {
  ingestReferenceCommand,
  logWarehouseEventCommand,
  lookupFailureWarehouseCommand,
  queryWarehouseCommand,
  schemaWarehouseCommand,
  syncWarehouseCommand,
  type WarehouseScope,
} from "./warehouse-commands";
import { warehouseFailure } from "./warehouse-errors";
import {
  parseWarehouseOptions,
  warehouseHelp,
  warehouseOptions,
  warehousePermittedOptions,
  warehouseReadOnlyCommands,
  warehouseUsage,
} from "./warehouse-options";

export {
  warehouseHelp,
  warehouseOptions,
  warehouseUsage,
  warehouseWords,
} from "./warehouse-options";

/** Takes the one positional query/search text out of argv and leaves its options. */
function splitQueryArgs(command: string, rest: string[]) {
  if (!["query", "search"].includes(command))
    return { positional: undefined, optionArgs: rest };
  try {
    const parsed = parseArgs({
      args: rest,
      options: warehouseOptions,
      allowPositionals: true,
      tokens: true,
    });
    if (parsed.positionals.length !== 1) throw new Error();
    const positional = parsed.positionals[0];
    const positions = new Set(
      parsed.tokens
        .filter(
          (t) => t.kind === "positional" || t.kind === "option-terminator",
        )
        .map((t) => t.index),
    );
    const optionArgs = rest.filter((_, i) => !positions.has(i));
    return { positional, optionArgs };
  } catch {
    throw new CliError(
      "USAGE",
      "Pass one query or search text and valid options.",
    );
  }
}

export async function warehouseCommand(
  args: string[],
  { root, io }: { root: string; io: CliIO },
  scope: WarehouseScope,
) {
  if (wantsHelp(args, warehouseOptions))
    return { data: { help: warehouseHelp } };
  const [command, ...rest] = args;
  scope.readOnly = warehouseReadOnlyCommands.includes(command);
  let db: string | undefined;
  try {
    const { positional, optionArgs } = splitQueryArgs(command, rest);
    const o = parseWarehouseOptions(optionArgs);
    db = o.db;
    const permitted = warehousePermittedOptions[command];
    if (
      !permitted ||
      Object.keys(o).some((k) => k !== "db" && !permitted.includes(k))
    )
      throw new CliError("USAGE", "Invalid warehouse command or option.", {
        usage: warehouseUsage,
      });
    const selected = db ?? io.env.REELS_WAREHOUSE_PATH;
    const dbPath = resolveDbPath(
      root,
      selected ? localPath(selected, "--db", io) : undefined,
      {},
      root,
    );
    switch (command) {
      case "sync":
        return { data: syncWarehouseCommand(o, io, root, dbPath) };
      case "status":
        return { data: statusWarehouse(dbPath) };
      case "schema":
        return schemaWarehouseCommand(o, dbPath);
      case "query":
      case "search":
        return await queryWarehouseCommand(
          command,
          o,
          io,
          dbPath,
          positional,
          scope,
        );
      case "lookup-failure":
        return {
          data: await lookupFailureWarehouseCommand(o, io, dbPath, scope),
        };
      case "log-decision":
      case "log-failure":
        return {
          data: await logWarehouseEventCommand(command, o, io, dbPath),
        };
      case "ingest-ref":
        return { data: await ingestReferenceCommand(o, io, dbPath) };
      default:
        throw new CliError("USAGE", "Invalid warehouse command or option.", {
          usage: warehouseUsage,
        });
    }
  } catch (error) {
    throw warehouseFailure(error, { command, readOnly: scope.readOnly, db });
  }
}
