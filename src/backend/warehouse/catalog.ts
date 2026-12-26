import { insert, rows } from "./sqlite";
import { fail, type DB } from "./types";
import { COLUMN_SEMANTICS_OVERRIDES } from "./catalog-semantics";
export const shadow = (name: string) => /^unstructured_docs_fts_/.test(name);
const grains: Record<string, string> = {
  dim_agent_runs: "One logical agent run; run kinds have separate namespaces",
  dim_agent_sessions:
    "One physical provider session; distinct from usage segments",
  fact_agent_decisions:
    "One recorded decision or user question; NULL reversal means unknown",
  fact_agent_failures:
    "One deduplicated automatic failure observation; not resolution knowledge",
  fact_agent_failure_notes:
    "One immutable recorded remedy or unsuccessful attempt",
  v_agents_failure_signatures:
    "One recurrence signature excluding guardian; notes aggregated before join",
  v_agents_decision_history:
    "One recorded decision or question with run context",
  warehouse_meta: "One build setting",
  warehouse_sources: "One configured source snapshot",
  dim_projects: "One production card",
  dim_outputs: "One project and source channel",
  fact_workflow_runs: "One current workflow run snapshot",
  dim_content_items: "One platform native publication",
  fact_content_metrics:
    "One publication, metric, basis, observation and snapshot",
  dim_video_features: "One measured publication",
  fact_account_daily:
    "One platform account and KST day; never a publication acquisition metric",
  dim_references: "One canonical reference publication",
  fact_reference_metrics:
    "One reference, metric, basis, observation and snapshot",
  ref_tags: "One reference and tag",
  reference_project_links: "One reference and project reuse relationship",
  fact_ai_sessions:
    "One provider session/model/role/stage/KST day/attribution/status segment",
  unstructured_docs: "One searchable document",
  unstructured_docs_fts: "One trigram indexed document",
  agents_tables: "One public table or view",
  agents_columns: "One table column",
  agents_joins: "One documented relationship",
  agents_metrics: "One metric definition",
  agents_queries: "One parameterized example",
  v_content_metric_latest:
    "Latest status per publication/metric/basis; not maximum value",
  v_reference_metric_latest: "Latest status per reference/metric/basis",
  v_agents_content_benchmark:
    "One publication/metric/unit/basis/age cohort; nearest center observation, latest tie; NULL topic/hook match NULL",
  v_agents_project_cost_roi:
    "One project with independently aggregated usage and performance",
  v_agents_reference_playbook: "One reference with metric/tag arrays",
  v_agents_ai_usage_patterns: "One KST day/provider/model/role/stage aggregate",
};
const semantics: Record<string, string> = {
  agent_session_id:
    "Stable hash of provider and physical session ID; never a token segment ID",
  run_key:
    "Namespaced logical run identity; herdr path or provider workflow ID",
  recurrence_key:
    "Hash of kind, tool, diagnostic code, exit code and redacted normalized template; not an incident ID",
  normalized_template:
    "Redacted short diagnostic with volatile IDs normalized; may group multiple incidents",
  classification:
    "Operational, test/validation, expected/noise, cancelled, approval denied, or unknown",
  was_reverted:
    "NULL unknown; 0 explicitly superseded without reversal; 1 explicitly reversed",
  source_locator:
    "Line or numbered section for returning to the private source",
  truncated:
    "1 when at least one decision text exceeded its Unicode code point cap",
  opinions_json:
    "Recorded reviewer opinions [{who,text}], not inferred agreement",
  evidence_refs_json:
    "Source references with URL queries removed and home paths masked",
  distinct_sessions:
    "Distinct physical sessions, excluding guardian; NULL sessions do not count",
  note_count:
    "Remedy/attempt records aggregated independently of automatic observations",
  message_redacted:
    "Redacted failure input retained for normalization during journal replay",
  session_kind:
    "Physical session role; guardian is approval review, not a worker",
  date_basis:
    "Explicit source time, event bounds, path estimate, journal receipt or unknown",
  outcome: "Recorded remedy outcome, not an automatically verified fix",
  recorded_by_provider: "Provider of the author of a manual knowledge entry",

  project_id: "Production card ID; null means no confirmed attribution",
  output_id: "Stable hash of project ID and original channel",
  content_key: "Stable hash of platform and native publication ID",
  ref_id: "Stable canonical platform/native ID or URL hash",
  session_id: "Stable aggregate segment ID, not the physical session ID",
  source_session_id: "Physical provider session ID",
  value: "Observed value; null is unknown, zero is measured zero",
  status: "Source observation/state, including failures",
  basis: "Source measurement window; compare only identical basis",
  native_metric: "Unmodified provider metric name",
  observed_at: "UTC observation instant; never inferred from publication date",
  published_at: "UTC publication instant when known",
  source_file: "Private local provenance locator",
  source_path: "Private local source locator",
  source_url: "Canonical public content URL",
  total_tokens:
    "Sum of all four known token components; partial observation is null",
  input_equiv_tokens:
    "Input-equivalent-v1: uncached + 1.25 creation + 0.1 read + 5 output; not dollars",
  cost_usd:
    "Observed/estimated cost with cost_status; reserved values excluded from cost totals",
  financial_roi: "Null: revenue has not been collected",
  usage_status:
    "complete, partial, date_estimated, or unsupported usage coverage",
  mapping_status: "exact/explicit/unmatched/ambiguous identity mapping",
  rn: "Latest observation rank; one is latest",
  metric:
    "Metric name; avg_watch_time_ms is milliseconds, not seconds; examples are not exhaustive",
  cohort:
    "Publication-age windows: 02h=1–3h, 24h=20–28h, 48h=42–54h, 07d=156–180h; NULL is unknown/outside",
  comparison_status:
    "comparable requires at least 3 distinct references; inspect missing age and small samples",
  relative_to_reference:
    "Owned value divided by same-cohort reference mean, only when benchmark_n>=3",
  benchmark_n:
    "Distinct references after deduplication per metric/unit/basis/cohort",
  session_count:
    "Distinct source sessions in this group; a session may appear in several groups",
  attribution_method:
    "explicit_id > longest run workspace > resource map; ambiguous matches stay unattributed",
  cost_status:
    "reserved is pending; only settled or estimated contributes to cost totals; unknown stays NULL",
  tags_json: "JSON tag array",
  metrics_json: "JSON latest metric observations",
};
export const snapshotPivot = `SELECT content_key,basis,snapshot_id,observed_at,
 MAX(CASE WHEN metric='reach' AND status='ok' THEN value END) reach,
 MAX(CASE WHEN metric='saved' AND status='ok' THEN value END) saved,
 MAX(CASE WHEN metric='likes' AND status='ok' THEN value END) likes,
 MAX(CASE WHEN metric='comments' AND status='ok' THEN value END) comments,
 MAX(CASE WHEN metric='shares' AND status='ok' THEN value END) shares,
 MAX(CASE WHEN metric='avg_watch_time_ms' AND status='ok' THEN value END) avg_watch_time_ms
 FROM fact_content_metrics GROUP BY content_key,basis,snapshot_id,observed_at`;
const retentionSource = `WITH pivot AS (${snapshotPivot})
 SELECT pivot.*,f.duration_sec FROM pivot JOIN dim_video_features f USING(content_key)`;
export const queries = [
  [
    "recurring-failures",
    "Failures recurring in at least two physical sessions",
    "SELECT * FROM v_agents_failure_signatures WHERE distinct_sessions>=2 AND classification NOT IN ('expected_or_noise','cancelled') ORDER BY distinct_sessions DESC,occurrence_count DESC LIMIT 20",
  ],
  [
    "repo-pitfalls",
    "Repository failure knowledge",
    "SELECT s.* FROM v_agents_failure_signatures s WHERE EXISTS(SELECT 1 FROM fact_agent_failures f LEFT JOIN dim_agent_sessions a USING(agent_session_id) WHERE f.recurrence_key=s.recurrence_key AND f.repo_key=:repo_key AND coalesce(a.session_kind,'main')<>'guardian') OR EXISTS(SELECT 1 FROM fact_agent_failure_notes n WHERE n.recurrence_key=s.recurrence_key AND n.repo_key=:repo_key) ORDER BY note_count DESC,distinct_sessions DESC LIMIT 20",
  ],
  [
    "prior-decisions",
    "Recent decisions, evidence and rollback",
    "SELECT * FROM v_agents_decision_history WHERE status='decided' ORDER BY decided_at DESC,decision_id DESC LIMIT 20",
  ],
  [
    "reverted-decisions",
    "Explicit reversals only; NULL means unconfirmed",
    "SELECT * FROM v_agents_decision_history WHERE was_reverted=1 OR status IN ('reverted','superseded') ORDER BY decided_at DESC LIMIT 20",
  ],
  [
    "open-questions",
    "Questions awaiting a human answer",
    "SELECT * FROM v_agents_decision_history WHERE status='waiting_user' ORDER BY decided_at DESC LIMIT 20",
  ],
  [
    "benchmark-cohort",
    "Compare an age cohort",
    "SELECT title,metric,value,reference_mean,benchmark_n,relative_to_reference,observed_at FROM v_agents_content_benchmark WHERE channel=:channel AND cohort='24h' AND metric='views' ORDER BY observed_at DESC LIMIT 20",
  ],
  [
    "project-usage",
    "Read project usage",
    "SELECT * FROM v_agents_project_cost_roi WHERE project_id=:project_id",
  ],
  [
    "reference-hook",
    "Read reference hooks",
    "SELECT source_url,hook_text,structure_pattern,cta_type,takeaways_json,metrics_json FROM v_agents_reference_playbook WHERE channel=:channel AND hook_family=:hook_family LIMIT 20",
  ],
  [
    "cache-by-model",
    "Weighted cache ratio",
    "SELECT model,SUM(cache_read_tokens)*1.0/NULLIF(SUM(uncached_input_tokens+cache_creation_tokens+cache_read_tokens),0) AS cache_read_ratio FROM fact_ai_sessions WHERE usage_status='complete' AND usage_date_kst>=:date_from GROUP BY model",
  ],
  [
    "unmatched-content",
    "Inspect mapping coverage",
    "SELECT content_key,platform,title,source_url,mapping_status FROM dim_content_items WHERE mapping_status IN('unmatched','ambiguous')",
  ],
  [
    "usage-coverage",
    "Inspect usage coverage",
    "SELECT provider,usage_status,attribution_method,COUNT(*) AS segments,COALESCE(SUM(total_tokens),0) AS total_tokens,COALESCE(SUM(CASE WHEN project_id IS NULL THEN total_tokens ELSE 0 END),0) AS unattributed_tokens,ROUND(100.0*SUM(CASE WHEN project_id IS NULL THEN total_tokens ELSE 0 END)/NULLIF(SUM(total_tokens),0),1) AS unattributed_pct FROM fact_ai_sessions GROUP BY provider,usage_status,attribution_method",
  ],
  [
    "snapshot-rates",
    "Reach-denominated snapshot rates",
    `WITH pivot AS (${snapshotPivot})
 SELECT *,100.0*saved/NULLIF(reach,0) save_rate_pct,100.0*(likes+comments+saved+shares)/NULLIF(reach,0) engagement_rate_pct FROM pivot`,
  ],
];
const metrics = [
  [
    "total_tokens",
    "uncached_input_tokens+cache_creation_tokens+cache_read_tokens+output_tokens",
    "Four observed components",
    "Partial values stay null",
    "fact_ai_sessions",
  ],
  [
    "input_equiv_tokens",
    "uncached_input_tokens+1.25*cache_creation_tokens+0.1*cache_read_tokens+5.0*output_tokens",
    "input-equivalent-v1",
    "Comparison weight, not billing",
    "fact_ai_sessions",
  ],
  [
    "cache_read_ratio",
    "SUM(cache_read_tokens)*1.0/NULLIF(SUM(uncached_input_tokens+cache_creation_tokens+cache_read_tokens),0)",
    "Complete input only",
    "Ratio of sums, not average ratios",
    "fact_ai_sessions",
  ],
  [
    "save_rate_pct",
    "100.0*saved/NULLIF(reach,0)",
    "Same snapshot/basis reach",
    "source_sql / snapshot-rates CTE pivots fact_content_metrics per snapshot/basis; missing stays null",
    "fact_content_metrics",
  ],
  [
    "engagement_rate_pct",
    "100.0*(likes+comments+saved+shares)/NULLIF(reach,0)",
    "Same snapshot/basis reach",
    "All components required; source_sql / snapshot-rates CTE pivots fact_content_metrics per snapshot/basis",
    "fact_content_metrics",
  ],
  [
    "retention_pct_of_duration",
    "CASE WHEN avg_watch_time_ms/1000.0<=duration_sec*3 THEN 100.0*(avg_watch_time_ms/1000.0)/NULLIF(duration_sec,0) END",
    "Measured duration seconds",
    "source_sql pivots avg_watch_time_ms per snapshot/basis then joins dim_video_features; milliseconds / 1000; >100% is possible",
    "dim_video_features",
  ],
  [
    "relative_to_reference",
    "value/NULLIF(reference_mean,0)",
    "Same cohort mean, n>=3",
    "Descriptive comparison, not causal effect",
    "v_agents_content_benchmark",
  ],
  [
    "financial_roi",
    "NULL",
    "Revenue not collected",
    "Cost efficiency is not revenue ROI",
    "v_agents_project_cost_roi",
  ],
];
// Explicit types for computed view expressions; base columns retain declared SQLite types.
const viewTypes: Record<string, Record<string, string>> = {
  v_agents_failure_signatures: {
    occurrence_count: "INTEGER",
    distinct_sessions: "INTEGER",
    distinct_runs: "INTEGER",
    first_seen_at: "TEXT",
    last_seen_at: "TEXT",
    note_count: "INTEGER",
    did_not_work_count: "INTEGER",
  },
  unstructured_docs_fts: {
    title: "TEXT",
    body: "TEXT",
    tags: "TEXT",
    unstructured_docs_fts: "INTEGER",
    rank: "REAL",
  },
  v_content_metric_latest: { rn: "INTEGER" },
  v_reference_metric_latest: { rn: "INTEGER" },
  v_agents_content_benchmark: {
    cohort: "TEXT",
    benchmark_n: "INTEGER",
    reference_mean: "REAL",
    reference_oldest_at: "TEXT",
    reference_newest_at: "TEXT",
    relative_to_reference: "REAL",
    comparison_status: "TEXT",
  },
  v_agents_project_cost_roi: {
    session_count: "INTEGER",
    turn_count: "INTEGER",
    uncached_input_tokens: "INTEGER",
    cache_creation_tokens: "INTEGER",
    cache_read_tokens: "INTEGER",
    output_tokens: "INTEGER",
    total_tokens: "INTEGER",
    input_equiv_tokens: "REAL",
    incomplete_segments: "INTEGER",
    cost_usd: "REAL",
    unpriced_segments: "INTEGER",
    model_distribution: "TEXT",
    published_metrics: "TEXT",
    financial_roi: "REAL",
    roi_status: "TEXT",
  },
  v_agents_reference_playbook: { tags_json: "TEXT", metrics_json: "TEXT" },
  v_agents_ai_usage_patterns: {
    model: "TEXT",
    agent_role: "TEXT",
    stage: "TEXT",
    session_count: "INTEGER",
    turn_count: "INTEGER",
    uncached_input_tokens: "INTEGER",
    cache_creation_tokens: "INTEGER",
    cache_read_tokens: "INTEGER",
    output_tokens: "INTEGER",
    total_tokens: "INTEGER",
    input_equiv_tokens: "REAL",
    cache_read_ratio: "REAL",
    incomplete_segments: "INTEGER",
    tool_call_count: "INTEGER",
    tool_read_bytes: "INTEGER",
    error_count: "INTEGER",
    retry_count: "INTEGER",
  },
};
const examples: Record<string, string[]> = {
  run_kind: ["herdr_run", "claude_workflow", "reels_workflow", "manual"],
  session_kind: ["main", "subagent", "workflow_agent", "guardian", "manual"],
  classification: [
    "operational",
    "test_or_validation",
    "expected_or_noise",
    "cancelled",
    "approval_denied",
    "unknown",
  ],
  failure_kind: [
    "tool_error",
    "command_failed",
    "mcp_error",
    "api_error",
    "workflow_failed",
    "workflow_blocked",
    "turn_aborted",
    "approval_denied",
    "process_crash",
  ],
  authority: ["cross_review", "orchestrator_ops", "human", "unknown"],
  outcome: ["fixed", "workaround", "did_not_work", "obsolete", "investigating"],
  date_basis: [
    "explicit",
    "event_min_max",
    "path_estimated",
    "journal_received",
    "unknown",
  ],
  run_key: ["manual:demo-run"],
  repo_key: ["demo-repo"],
  decision_id: ["cli:demo-decision"],
  normalized_template: ["EPERM cannot open demo lock"],

  metric: [
    "views",
    "reach",
    "saved",
    "likes",
    "comments",
    "shares",
    "avg_watch_time_ms",
    "skip_rate_pct",
  ],
  basis: ["lifetime", "cumulative"],
  cohort: ["02h", "24h", "48h", "07d"],
  comparison_status: [
    "comparable",
    "small_sample",
    "no_comparable_reference",
    "age_unknown_or_outside_window",
  ],
  usage_status: ["complete", "partial", "date_estimated", "unsupported"],
  attribution_method: [
    "explicit_id",
    "workspace_exact",
    "first_prompt_run_path",
    "explicit_map",
    "ambiguous",
    "unmatched",
  ],
  cost_status: ["unknown", "reserved", "settled", "estimated"],
  mapping_status: ["exact", "explicit", "unmatched", "ambiguous"],
  platform: ["instagram", "naver_blog", "youtube", "naver_clip"],
  channel: ["reels", "blog", "youtube", "clip", "card-news", "project"],
  provider: ["claude", "codex", "api"],
  ownership: ["owned", "reference", "agent"],
  unit: ["count", "ms", "percent"],
};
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
