import type * as Sqlite from "node:sqlite";

let loaded: typeof Sqlite | undefined;

/**
 * `node:sqlite`, loaded on first use. Loading it prints an ExperimentalWarning on Node 22, which
 * would end up in every CLI and bridge stderr; that one warning is dropped, others pass through.
 * Loading lazily also keeps processes that never open a store from loading SQLite at all.
 */
export function sqlite(): typeof Sqlite {
  if (loaded) return loaded;
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning?.message;
    if (/SQLite is an experimental feature/.test(text ?? "")) return;
    return (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    loaded = process.getBuiltinModule("node:sqlite") as typeof Sqlite;
  } finally {
    process.emitWarning = emit;
  }
  return loaded;
}
