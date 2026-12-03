import { fail, type DB, type Row } from "./types";
import { MAX_RESULT_BYTES, limitValue } from "./query";
import { meta } from "./sqlite";
export type SearchOptions = {
  channel?: string;
  ownership?: string;
  entityType?: string;
  limit?: number;
};
export function searchWarehouse(
  db: DB,
  text: string,
  options: SearchOptions = {},
) {
  text = text.normalize("NFC");
  const terms = text.trim().split(/\s+/).filter(Boolean);
  if (!terms.length || text.length > 256 || terms.length > 16)
    fail(
      "INVALID_SEARCH",
      "Search needs 1–16 terms and at most 256 characters.",
    );
  if (options.ownership && !["owned", "reference"].includes(options.ownership))
    fail("INVALID_SEARCH", "Invalid ownership.");
  if (
    options.channel &&
    !["reels", "blog", "youtube", "clip", "card-news", "project"].includes(
      options.channel,
    )
  )
    fail("INVALID_SEARCH", "Invalid channel.");
  if (
    options.entityType &&
    ![
      "owned_project",
      "owned_reel",
      "owned_blog",
      "reference_reel",
      "reference_blog",
      "review_note",
    ].includes(options.entityType)
  )
    fail("INVALID_SEARCH", "Invalid entity type.");
  const long = terms.filter((t) => [...t].length >= 3),
    short = terms.filter((t) => [...t].length < 3),
    params: (string | number)[] = [],
    where: string[] = [];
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
  for (const [k, v] of [
    ["channel", options.channel],
    ["ownership", options.ownership],
    ["entity_type", options.entityType],
  ])
    if (v) {
      where.push(`d.${k}=?`);
      params.push(v);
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
  const costQuery = db.prepare(
    "SELECT * FROM v_agents_project_cost_roi WHERE project_id=?",
  );
  const projectCost = (id: string) => {
    if (!costs.has(id)) costs.set(id, costQuery.get(id) ?? null);
    return costs.get(id);
  };
  const results = hits.slice(0, cap).map((d) => {
    const ref = d.ownership === "reference",
      entity = ref
        ? "dim_references"
        : d.entity_type === "owned_project"
          ? "dim_projects"
          : "dim_content_items",
      key = ref
        ? "ref_id"
        : d.entity_type === "owned_project"
          ? "project_id"
          : "content_key";
    const metadata = db
      .prepare(`SELECT * FROM ${entity} WHERE ${key}=?`)
      .get(d.entity_id);
    const metrics =
      d.entity_type === "owned_project"
        ? []
        : db
            .prepare(
              `SELECT * FROM ${ref ? "v_reference_metric_latest" : "v_content_metric_latest"} WHERE ${key}=?`,
            )
            .all(d.entity_id);
    const cost = d.project_id ? projectCost(d.project_id) : null;
    const lower = d.body.toLowerCase(),
      at = Math.max(0, ...terms.map((t) => lower.indexOf(t.toLowerCase()))),
      start = Math.max(0, at - 80);
    return {
      doc_id: d.doc_id,
      entity_type: d.entity_type,
      entity_id: d.entity_id,
      channel: d.channel,
      ownership: d.ownership,
      title: d.title,
      source_path: d.source_path,
      snippet: d.body.slice(start, start + 400),
      rank: d.rank,
      metadata,
      metrics,
      project_cost: cost,
    };
  });
  const result = {
    results,
    rowCount: results.length,
    truncated: hits.length > cap,
    mode: long.length ? "trigram_with_short_terms" : "bounded_substring_scan",
    filters: options,
    buildId: meta(db, "build_id"),
  };
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES)
    fail("RESULT_TOO_LARGE", "Search result exceeds 2 MiB.", 11);
  return result;
}
