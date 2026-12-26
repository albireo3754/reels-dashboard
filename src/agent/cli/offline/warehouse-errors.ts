import { safeWarehouseErrorDetail, WarehouseError } from "../../../backend/warehouse";
import { CliError, exitCodes, ruleOf, type ErrorDetails } from "../outcome";
import { firstIssue, shellArg } from "../tool-command";
import { eventOption } from "./warehouse-options";

type Failed = {
  command: string;
  readOnly: boolean;
  /** The warehouse the caller named, which a suggested command has to name as well. */
  db?: string;
  usage?: string;
  /** The event came from options and not from JSON. */
  byFlags?: boolean;
};

/** Input that does not fit its schema: every field with its reason, by the name the caller wrote. */
function refusedInput({ code, message, details }: WarehouseError, { command, usage, byFlags }: Failed) {
  const issues = (details!.issues as { path: PropertyKey[]; message: string }[]).map(({ path, message }) => ({
    path: byFlags && path.length ? [eventOption(String(path[0]))] : path,
    message,
  }));
  return new CliError(code, `${message} ${firstIssue(issues)}`, {
    ...ruleOf("invalid"),
    ...details,
    issues,
    // A source that sync reads is not an argument.
    ...(command === "sync" ? {} : { usage }),
  });
}

/** What the kind alone does not say. */
function advice(code: string, db: string): ErrorDetails {
  switch (code) {
    case "WAREHOUSE_MISSING":
      // It writes the warehouse, so it is advice and not a next command.
      return { hint: `Build it with reels warehouse sync${db}. That reads the sources and writes only the warehouse.` };
    case "RESULT_TOO_LARGE":
      return { retry: "fix_input" };
    case "WAREHOUSE_DURABILITY_UNCERTAIN":
    case "INGEST_DURABILITY_UNCERTAIN":
      return { next: [`reels warehouse status${db}`] };
    default:
      return {};
  }
}

/** What the CLI reports for an error of the warehouse. The exit code comes from the error's kind. */
export function warehouseFailure(error: unknown, call: Failed) {
  const { command, readOnly, db } = call;
  if (error instanceof CliError) return error;
  if (error instanceof WarehouseError && error.details?.issues) return refusedInput(error, call);
  if (error instanceof WarehouseError) {
    const { exitCode, retry } = ruleOf(error.kind, readOnly);
    return new CliError(error.code, error.message, {
      exitCode,
      retry,
      writeOutcome: error.details?.durable ? "applied" : readOnly ? "none" : "not_applied",
      ...advice(error.code, db === undefined ? "" : ` --db ${shellArg(db)}`),
      ...error.details,
    });
  }
  return new CliError(
    "WAREHOUSE_IO",
    "Warehouse operation failed; previous complete data is preserved. Inspect source formats and access.",
    {
      exitCode: exitCodes.localIo,
      writeOutcome: readOnly ? "none" : "not_applied",
      phase: command,
      detail: safeWarehouseErrorDetail(error),
    },
  );
}
