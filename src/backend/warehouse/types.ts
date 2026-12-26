import type { DatabaseSync } from "node:sqlite";
import type { ErrorKind } from "../../shared/lib/error-kind";
export type Row = Record<string, any>;
export type DB = DatabaseSync;
export type SourceOptions = {
  reelsDb?: string | null;
  lakeDb?: string | null;
  refsDir?: string | null;
  claudeDir?: string | null;
  codexDir?: string | null;
  creditsFile?: string | null;
  agentRunsDirs?: string[] | null;
  agyDir?: string | null;
};
export type BuildOptions = SourceOptions & {
  dbPath: string;
  profileRoot: string;
  beforeRename?: () => void;
};
export type UsageEvent = {
  id: string;
  provider: "claude" | "codex" | "api";
  session: string;
  sourceType: string;
  file: string;
  timestamp: string;
  model?: string;
  role?: string;
  stage?: string;
  cwd?: string;
  projectId?: string;
  runId?: string;
  parent?: string;
  tokens: [number | null, number | null, number | null, number | null];
  status?: string;
  turns?: number;
  tools?: number;
  readBytes?: number;
  errors?: number;
  retries?: number;
  cost?: number;
  costStatus?: string;
};
/** The kind says what went wrong; the CLI alone gives it an exit code. */
export class WarehouseError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly kind: ErrorKind = "invalid",
    readonly details?: Row,
  ) {
    super(message);
  }
}
export function fail(code: string, message: string, kind?: ErrorKind): never {
  throw new WarehouseError(code, message, kind);
}
/** Refuses input that does not fit its schema: which fields and why, without what they held. */
export function refuseInput(
  code: string,
  message: string,
  { issues }: { issues: readonly { path: PropertyKey[]; message: string }[] },
): never {
  throw new WarehouseError(code, message, "invalid", {
    issues: issues.map(({ path, message }) => ({ path, message })),
  });
}
export const hashable = (value: unknown): string =>
  JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
export function iso(value: unknown): string | null {
  if (value == null || value === "") return null;
  const date = new Date(value as string | number);
  if (!Number.isFinite(date.getTime()))
    fail("INVALID_DATE", "Invalid source timestamp.");
  return date.toISOString();
}
export const integer = (n: unknown): number | null =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
