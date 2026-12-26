import { fail, type DB, type Row } from "./types";
import { MAX_RESULT_BYTES, limitValue } from "./query";
import { meta } from "./sqlite";
export type SearchOptions = {
  channel?: string;
  ownership?: string;
  entityType?: string;
  limit?: number;
  include?: ReadonlyArray<"metadata" | "metrics" | "cost">;
};
export function searchIncludes(
  value: readonly string[],
): NonNullable<SearchOptions["include"]> {
  if (value.some((part) => !["metadata", "metrics", "cost"].includes(part)))
    fail(
      "INVALID_INPUT",
      "Search --include accepts metadata,metrics,cost only.",
    );
  return value as NonNullable<SearchOptions["include"]>;
}
export function searchWarehouse(
  db: DB,
  text: string,
  options: SearchOptions = {},
) {
  const include = searchIncludes(options.include ?? []);
  text = text.normalize("NFC");
  const terms = text.trim().split(/\s+/).filter(Boolean);
  if (!terms.length || text.length > 256 || terms.length > 16)
    fail(
      "INVALID_SEARCH",
      "Search needs 1–16 terms and at most 256 characters.",
    );
  if (
    options.ownership &&
    !["owned", "reference", "agent"].includes(options.ownership)
  )
    fail("INVALID_SEARCH", "Invalid ownership.");
  if (
    options.channel &&
    ![
      "reels",
      "blog",
      "youtube",
      "clip",
      "card-news",
      "project",
      "agent",
      "naver-clip",
    ].includes(options.channel)
  )
    fail("INVALID_SEARCH", "Invalid channel.");
  if (
    options.entityType &&
    ![
      "owned_project",
      "owned_reel",
      "owned_blog",
      "owned_clip",
      "owned_youtube",
      "owned_content",
      "reference_reel",
      "reference_blog",
      "review_note",
      "agent_run",
      "agent_decision",
      "agent_failure_sig",
      "agent_failure_note",
    ].includes(options.entityType)
  )
    fail("INVALID_SEARCH", "Invalid entity type.");
  const long = terms.filter((t) => [...t].length >= 3),
    short = terms.filter((t) => [...t].length < 3),
    params: (string | number)[] = [],
    where: string[] = [];
  const agentScope =
    options.ownership === "agent" ||
    options.channel === "agent" ||
    options.entityType?.startsWith("agent_");
  if (!agentScope) where.push("d.ownership <> 'agent'");
  if (long.length) {
    where.push("unstructured_docs_fts MATCH ?");
    params.push(
      long.map((t) => '"' + t.replaceAll('"', '""') + '"').join(" AND "),
    );
  }
  for (const term of short) {
    where.push("instr(lower(d.title||' '||d.body||' '||d.tags),lower(?))>0");
    params.push(term);
  }
  const scopeWhere: string[] = agentScope ? [] : ["d.ownership <> 'agent'"],
    scopeParams: string[] = [];
  for (const [k, v] of [
    ["channel", options.channel === "naver-clip" ? "clip" : options.channel],
    ["ownership", options.ownership],
    ["entity_type", options.entityType],
  ])
    if (v) {
      where.push(`d.${k}=?`);
      params.push(v);
      scopeWhere.push(`d.${k}=?`);
      scopeParams.push(v);
    }
  const cap = limitValue(options.limit, 20, 100),
    rank = long.length
      ? "bm25(unstructured_docs_fts,5,1,2)"
      : "CASE WHEN instr(lower(d.title),lower(?))>0 THEN -1 ELSE 0 END";
  if (!long.length) params.unshift(terms[0]);
  params.push(cap + 1);
  const hits = db
    .prepare(
      `SELECT d.*,${rank} AS rank FROM unstructured_docs d ${long.length ? "JOIN unstructured_docs_fts ON unstructured_docs_fts.rowid=d.rowid" : ""} WHERE ${where.join(" AND ")} ORDER BY rank,${long.length ? "" : "d.updated_at DESC,"}d.doc_id LIMIT ?`,
    )
    .all(...params) as Row[];
  const costs = new Map<string, Row | null>();
  const costQuery = include.includes("cost")
    ? db.prepare("SELECT * FROM v_agents_project_cost_roi WHERE project_id=?")
    : undefined;
  const projectCost = (id: string) => {
    if (!costs.has(id)) costs.set(id, costQuery!.get(id) ?? null);
    return costs.get(id);
  };
  const results = hits.slice(0, cap).map((d) => {
    const agentEntities: Record<string, [string, string]> = {
      agent_run: ["dim_agent_runs", "run_key"],
      agent_decision: ["fact_agent_decisions", "decision_id"],
      agent_failure_sig: ["v_agents_failure_signatures", "recurrence_key"],
      agent_failure_note: ["fact_agent_failure_notes", "note_id"],
    };
    const agent = agentEntities[d.entity_type];
    const ref = d.ownership === "reference",
      entity = agent
        ? agent[0]
        : ref
          ? "dim_references"
          : d.entity_type === "owned_project"
            ? "dim_projects"
            : "dim_content_items",
      key = agent
        ? agent[1]
        : ref
          ? "ref_id"
          : d.entity_type === "owned_project"
            ? "project_id"
            : "content_key";
    const metadata = include.includes("metadata")
      ? db.prepare(`SELECT * FROM ${entity} WHERE ${key}=?`).get(d.entity_id)
      : undefined;
    const metrics = !include.includes("metrics")
      ? undefined
      : agent || d.entity_type === "owned_project"
        ? []
        : db
            .prepare(
              `SELECT * FROM ${ref ? "v_reference_metric_latest" : "v_content_metric_latest"} WHERE ${key}=?`,
            )
            .all(d.entity_id);
    if (include.includes("cost") && d.project_id) projectCost(d.project_id);
    const lower = d.body.toLowerCase(),
      at = Math.max(0, ...terms.map((t) => lower.indexOf(t.toLowerCase()))),
      start = Math.max(0, at - 80);
    return {
      doc_id: d.doc_id,
      entity_type: d.entity_type,
      entity_id: d.entity_id,
      project_id: d.project_id,
      entity_table: entity,
      entity_key: key,
      channel: d.channel,
      ownership: d.ownership,
      title: d.title,
      source_path: d.source_path,
      snippet: d.body.slice(start, start + 400),
      rank: d.rank,
      ...(include.includes("metadata") ? { metadata } : {}),
      ...(include.includes("metrics") ? { metrics } : {}),
    };
  });
  const result = {
    results,
    rowCount: results.length,
    truncated: hits.length > cap,
    mode: long.length ? "trigram_with_short_terms" : "bounded_substring_scan",
    filters: options,
    buildId: meta(db, "build_id"),
    ...(include.includes("cost")
      ? {
          projects: Object.fromEntries(
            [...costs].filter(
              (entry): entry is [string, Row] => entry[1] !== null,
            ),
          ),
        }
      : {}),
    ...(results.length === 0
      ? {
          scopeDocCount: Number(
            db
              .prepare(
                `SELECT count(*) AS n FROM unstructured_docs d${scopeWhere.length ? ` WHERE ${scopeWhere.join(" AND ")}` : ""}`,
              )
              .get(...scopeParams)!.n,
          ),
        }
      : {}),
  };
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES)
    fail(
      "RESULT_TOO_LARGE",
      "Search result exceeds 2 MiB. Remove --include or reduce --limit.",
      "local_io",
    );
  return result;
}
