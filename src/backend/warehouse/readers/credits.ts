import { integer, iso, fail, type Row, type UsageEvent } from "../types";
import { hash } from "../identity";
import { jsonl } from "./files";
export function readCredits(file: string) {
  const log = jsonl(file),
    byId = new Map<string, Row>(),
    seen = new Set<string>();
  for (const row of log.data) {
    if (
      !["reserve", "settle"].includes(row.type) ||
      typeof row.id !== "string" ||
      integer(row.microUsd) === null ||
      integer(row.at) === null
    )
      fail("SOURCE_PARSE", "Invalid credit reservation record.");
    const identity = hash(row);
    if (seen.has(identity)) continue;
    seen.add(identity);
    const key = `${row.provider}:${row.id}`,
      old = byId.get(key) ?? { reserve: 0 };
    byId.set(key, {
      ...old,
      ...row,
      reserve: old.reserve + (row.type === "reserve" ? row.microUsd : 0),
      settled: row.type === "settle" ? row.microUsd : old.settled,
    });
  }
  const events: UsageEvent[] = [...byId].map(([key, r]) => ({
    id: key,
    provider: "api",
    session: key,
    sourceType: "credit_reservation",
    file,
    timestamp: iso(r.at)!,
    projectId: r.projectId,
    tokens: [null, null, null, null],
    status: "partial",
    cost: (r.settled ?? r.reserve) / 1e6,
    costStatus: r.settled !== undefined ? "settled" : "reserved",
  }));
  return { events, warnings: log.pending ? ["pending_jsonl_tail"] : [] };
}
