import { insert, rows } from "./sqlite";
import { fail, type DB } from "./types";
import { COLUMN_SEMANTICS_OVERRIDES } from "./catalog-semantics";
import {
  examples,
  grains,
  metrics,
  queries,
  retentionSource,
  semantics,
  snapshotPivot,
  viewTypes,
} from "./catalog-data";

export { queries, snapshotPivot };
export const shadow = (name: string) => /^unstructured_docs_fts_/.test(name);

export function refreshCatalogExamples(db: DB) {
  for (const row of rows(db, "agents_columns")) {
    if (
      !examples[row.column_name] ||
      /^(?:dim_agent_|fact_agent_|v_agents_(?:failure|decision))/.test(
        row.table_name,
      )
    )
      continue;
    const values = db
      .prepare(
        `SELECT DISTINCT "${row.column_name}" v FROM "${row.table_name}"
      WHERE "${row.column_name}" IS NOT NULL ORDER BY 1 LIMIT 12`,
      )
      .all()
      .map((r) => String(r.v));
    db.prepare(
      "UPDATE agents_columns SET example_value=? WHERE table_name=? AND column_name=?",
    ).run(
      JSON.stringify(
        [...new Set([...values, ...examples[row.column_name]])].slice(0, 16),
      ),
      row.table_name,
      row.column_name,
    );
  }
}
export function seedCatalog(db: DB) {
  const objects = db
    .prepare(
      "SELECT name,type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%'",
    )
    .all();
  for (const { name, type } of objects) {
    const table = String(name);
    if (shadow(table)) continue;
    const cols = db.prepare(`PRAGMA table_xinfo("${table}")`).all();
    if (!grains[table])
      fail("CATALOG_INCOMPLETE", "Table semantics are missing.", "mismatch");
    insert(db, "agents_tables", {
      table_name: table,
      layer:
        type === "view"
          ? "mart"
          : table.startsWith("dim_")
            ? "dim"
            : table.startsWith("fact_")
              ? "fact"
              : table.startsWith("unstructured")
                ? "search"
                : "meta",
      grain: grains[table],
      description: grains[table],
      primary_key: JSON.stringify(cols.filter((c) => c.pk).map((c) => c.name)),
      refresh_source: "Atomic warehouse sync or durable reference replay",
      sample_question: `What does ${table} contain?`,
    });
    for (const c of cols) {
      const name = String(c.name),
        unit = /tokens$/.test(name)
          ? "tokens"
          : /(_at|_utc)$/.test(name)
            ? "UTC ISO8601"
            : /(_sec|_hours)$/.test(name)
              ? name.endsWith("_hours")
                ? "hours"
                : "seconds"
              : name === "cost_usd"
                ? "USD"
                : /(_count|_n)$/.test(name)
                  ? "count"
                  : null;
      const dataType = viewTypes[table]?.[name] ?? c.type;
      if (!dataType)
        fail(
          "CATALOG_INCOMPLETE",
          `Explicit type missing for ${table}.${name}.`,
          "mismatch",
        );
      insert(db, "agents_columns", {
        table_name: table,
        column_name: name,
        data_type: dataType,
        semantics:
          COLUMN_SEMANTICS_OVERRIDES[`${table}.${name}`] ?? semantics[name] ??
          `${name.replaceAll("_", " ")} in ${grains[table].toLowerCase()}; source unknowns remain null`,
        unit,
        nullable: c.notnull || c.pk ? 0 : 1,
        example_value: examples[name] ? JSON.stringify(examples[name]) : null,
      });
    }
  }
  insert(db, "agents_joins", {
    left_table: "dim_agent_sessions",
    right_table: "fact_ai_sessions",
    join_sql:
      "dim_agent_sessions.provider=fact_ai_sessions.provider AND dim_agent_sessions.source_session_id=fact_ai_sessions.source_session_id",
    cardinality: "1:N",
    description:
      "Physical session to usage segments; preaggregate before joining failures",
  });
  for (const [l, r, key, cardinality, description] of [
    [
      "dim_agent_runs",
      "dim_agent_sessions",
      "run_key",
      "1:N",
      "Attributed physical sessions",
    ],
    [
      "dim_agent_runs",
      "fact_agent_decisions",
      "run_key",
      "1:N",
      "Recorded decisions and questions",
    ],
    [
      "dim_agent_sessions",
      "fact_agent_failures",
      "agent_session_id",
      "1:N",
      "Automatic observations",
    ],
    [
      "v_agents_failure_signatures",
      "fact_agent_failure_notes",
      "recurrence_key",
      "1:N",
      "Knowledge; aggregate before joining observations",
    ],
    [
      "dim_projects",
      "dim_outputs",
      "project_id",
      "1:N",
      "Channel work, not publication count",
    ],
    [
      "dim_outputs",
      "dim_content_items",
      "output_id",
      "1:N",
      "Confirmed native publications",
    ],
    [
      "dim_content_items",
      "fact_content_metrics",
      "content_key",
      "1:N",
      "Repeated observations must not be summed",
    ],
    [
      "dim_references",
      "fact_reference_metrics",
      "ref_id",
      "1:N",
      "Repeated observations",
    ],
    [
      "dim_projects",
      "fact_ai_sessions",
      "project_id",
      "1:N",
      "Aggregate before joining performance",
    ],
    [
      "dim_references",
      "reference_project_links",
      "ref_id",
      "1:N",
      "N:M reuse via bridge",
    ],
    [
      "dim_projects",
      "reference_project_links",
      "project_id",
      "1:N",
      "N:M reuse via bridge",
    ],
  ])
    insert(db, "agents_joins", {
      left_table: l,
      right_table: r,
      join_sql: `${l}.${key}=${r}.${key}`,
      cardinality,
      description,
    });
  insert(db, "agents_joins", {
    left_table: "dim_content_items",
    right_table: "fact_account_daily",
    join_sql:
      "dim_content_items.platform=fact_account_daily.platform AND dim_content_items.account_id=fact_account_daily.account_id AND :date_kst=fact_account_daily.date_kst",
    cardinality: "N:1 per date",
    description:
      "Account context only; never attribute follows to a publication",
  });
  for (const [
    metric_name,
    formula_sql,
    denominator,
    caveat,
    owner_table,
  ] of metrics)
    insert(db, "agents_metrics", {
      metric_name,
      formula_sql,
      source_sql: ["save_rate_pct", "engagement_rate_pct"].includes(metric_name)
        ? snapshotPivot
        : metric_name === "retention_pct_of_duration"
          ? retentionSource
          : `SELECT * FROM ${owner_table}`,
      denominator,
      caveat,
      owner_table,
    });
  for (const [query_id, title, sql_template] of queries)
    insert(db, "agents_queries", {
      query_id,
      title,
      intent: title,
      sql_template,
      tags: '["analysis"]',
    });
}
export function catalog(db: DB, table?: string) {
  const tables = rows(db, "agents_tables").filter(
    (r) => !table || r.table_name === table,
  );
  if (table && !tables.length)
    fail("UNKNOWN_TABLE", "Table is not in the warehouse catalog.");
  return {
    tables,
    columns: rows(db, "agents_columns").filter(
      (r) => !table || r.table_name === table,
    ),
    joins: rows(db, "agents_joins").filter(
      (r) => !table || r.left_table === table || r.right_table === table,
    ),
    metrics: rows(db, "agents_metrics").filter(
      (r) => !table || r.owner_table === table,
    ),
    queries: rows(db, "agents_queries")
      .filter((r) => !table || r.sql_template.includes(table))
      .map((r) => ({
        ...r,
        query_id: r.query_id,
        title: r.title,
        example_sql: r.sql_template
          .replace(/:project_id\b/g, "'demo-project'")
          .replace(/:channel\b/g, "'reels'")
          .replace(/:hook_family\b/g, "'question'")
          .replace(/:date_from\b/g, "'2026-01-01'")
          .replace(/:repo_key\b/g, "'demo-repo'"),
      })),
  };
}

/** Compact first look; JSON schema retains every column and executable formula source. */
export function plainCatalog(data: ReturnType<typeof catalog>) {
  if (data.tables.length === 1) {
    const table = data.tables[0];
    const cell = (value: unknown) => String(value ?? "—").replaceAll("|", "\\|").replace(/\r?\n/g, " ");
    return [
      `# ${table.table_name}`,
      "",
      table.grain,
      "",
      "| 열 | 타입 | 단위 | NULL | 의미 |",
      "| --- | --- | --- | --- | --- |",
      ...data.columns.map((c) => `| ${[c.column_name, c.data_type, c.unit, c.nullable ? "yes" : "no", c.semantics].map(cell).join(" | ")} |`),
      "",
      "Use schema --table NAME without --plain for examples and executable SQL (JSON).",
    ].join("\n");
  }
  const lines = [
    "# Warehouse schema",
    "",
    "| Table / view | Grain | Key columns (type) |",
    "| --- | --- | --- |",
  ];
  const keyNames = new Set([
    "project_id",
    "content_key",
    "ref_id",
    "metric",
    "basis",
    "value",
    "observed_at",
    "usage_status",
    "total_tokens",
    "source_url",
    "cohort",
    "comparison_status",
    "relative_to_reference",
  ]);
  for (const table of data.tables) {
    const columns = data.columns.filter(
      (c) => c.table_name === table.table_name,
    );
    const core = [
      ...columns.filter((c) => keyNames.has(c.column_name)),
      ...columns.filter((c) => !keyNames.has(c.column_name)),
    ].slice(0, 7);
    lines.push(
      `| ${table.table_name} | ${table.grain} | ${core.map((c) => `${c.column_name}:${c.data_type}`).join(", ")}${columns.length > core.length ? ` (+${columns.length - core.length})` : ""} |`,
    );
  }
  lines.push(
    "",
    "## Joins",
    ...data.joins.map((j) => `- ${j.cardinality}: ${j.join_sql}`),
  );
  lines.push(
    "",
    "## Recommended queries",
    ...data.queries.map((q) => `- ${q.query_id}: ${q.title}`),
  );
  lines.push(
    "",
    "Use schema --table NAME --plain for all columns and meanings; omit --plain for examples and executable SQL (JSON).",
  );
  return lines.join("\n");
}
