export const SCHEMA_VERSION = 3;
export const DDL = `PRAGMA foreign_keys=ON;
CREATE TABLE warehouse_meta (
  key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL
) STRICT;
CREATE TABLE warehouse_sources (
  source_id TEXT PRIMARY KEY NOT NULL, source_kind TEXT NOT NULL,
  source_path TEXT NOT NULL, snapshot_at TEXT NOT NULL, source_version TEXT,
  content_hash TEXT, row_count INTEGER NOT NULL CHECK(row_count>=0),
  state TEXT NOT NULL, warnings_json TEXT NOT NULL CHECK(json_valid(warnings_json))
) STRICT;
CREATE TABLE dim_projects (
  project_id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL,
  kind TEXT NOT NULL, stage TEXT NOT NULL, project_date TEXT,
  workspace_path TEXT, source_updated_at TEXT, source_file TEXT NOT NULL
) STRICT;
CREATE TABLE dim_outputs (
  output_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES dim_projects(project_id),
  source_channel TEXT NOT NULL, channel TEXT NOT NULL,
  status TEXT, registered INTEGER NOT NULL CHECK(registered IN(0,1)),
  published_at TEXT, source_url TEXT, created_at TEXT,
  UNIQUE(project_id,source_channel), UNIQUE(output_id,project_id)
) STRICT;
CREATE TABLE fact_workflow_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT REFERENCES dim_projects(project_id), output_id TEXT,
  channel TEXT, title TEXT NOT NULL, definition TEXT, origin TEXT NOT NULL,
  status TEXT NOT NULL, stage TEXT NOT NULL, step_id TEXT, step_title TEXT,
  waiting_on TEXT, blocked_reason TEXT, workspace_path TEXT,
  started_at TEXT, updated_at TEXT, ended_at TEXT,
  UNIQUE(run_id,project_id),
  FOREIGN KEY(output_id,project_id) REFERENCES dim_outputs(output_id,project_id),
  CHECK(output_id IS NULL OR project_id IS NOT NULL)
) STRICT;
CREATE TABLE dim_content_items (
  content_key TEXT PRIMARY KEY NOT NULL,
  platform TEXT NOT NULL, native_id TEXT NOT NULL, account_id TEXT,
  project_id TEXT REFERENCES dim_projects(project_id), output_id TEXT,
  channel TEXT NOT NULL, title TEXT, topic TEXT, hook_family TEXT,
  source_url TEXT, published_at TEXT, source_content_id TEXT,
  mapping_status TEXT NOT NULL CHECK(mapping_status IN('exact','explicit','unmatched','ambiguous')),
  UNIQUE(platform,native_id),
  FOREIGN KEY(output_id,project_id) REFERENCES dim_outputs(output_id,project_id),
  CHECK(output_id IS NULL OR project_id IS NOT NULL)
) STRICT;
CREATE TABLE fact_content_metrics (
  content_key TEXT NOT NULL REFERENCES dim_content_items(content_key),
  metric TEXT NOT NULL, native_metric TEXT NOT NULL, unit TEXT NOT NULL,
  basis TEXT NOT NULL, value REAL, status TEXT NOT NULL,
  observed_at TEXT NOT NULL, snapshot_id TEXT NOT NULL,
  age_hours REAL, source_day TEXT, source_tz TEXT,
  collection_method TEXT NOT NULL, source_file TEXT NOT NULL,
  PRIMARY KEY(content_key,metric,basis,observed_at,snapshot_id),
  CHECK(status<>'ok' OR value IS NOT NULL), CHECK(age_hours IS NULL OR age_hours>=0)
) STRICT;
CREATE TABLE dim_video_features (
  content_key TEXT PRIMARY KEY NOT NULL REFERENCES dim_content_items(content_key),
  duration_sec REAL CHECK(duration_sec>=0), cuts INTEGER CHECK(cuts>=0),
  avg_shot_sec REAL, first_cut_sec REAL, cuts_first3s INTEGER, cuts_per10s REAL,
  longest_shot_sec REAL, motion_all REAL, motion_first3s REAL,
  opening_text TEXT, closing_text TEXT, has_end_cta INTEGER CHECK(has_end_cta IN(0,1)),
  measured_at TEXT, source_file TEXT NOT NULL
) STRICT;
CREATE TABLE fact_account_daily (
  platform TEXT NOT NULL, account_id TEXT NOT NULL, date_kst TEXT NOT NULL,
  source_tz TEXT NOT NULL, window_start_utc TEXT, window_end_utc TEXT,
  is_partial_day INTEGER NOT NULL CHECK(is_partial_day IN(0,1)),
  profile_views INTEGER, profile_views_status TEXT NOT NULL,
  follows INTEGER, unfollows INTEGER, net_follows INTEGER,
  follows_status TEXT NOT NULL, observed_at TEXT NOT NULL, source_file TEXT NOT NULL,
  PRIMARY KEY(platform,account_id,date_kst),
  CHECK(profile_views_status<>'ok' OR profile_views IS NOT NULL),
  CHECK(follows_status<>'ok' OR (follows IS NOT NULL AND unfollows IS NOT NULL))
) STRICT;
CREATE TABLE dim_references (
  ref_id TEXT PRIMARY KEY NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN('reels','blog','youtube','clip')),
  platform TEXT NOT NULL, native_id TEXT, source_url TEXT NOT NULL,
  creator_handle TEXT, title TEXT, topic TEXT, hook_family TEXT, hook_text TEXT,
  structure_pattern TEXT, cta_type TEXT, language TEXT,
  duration_sec REAL CHECK(duration_sec>=0), word_count INTEGER CHECK(word_count>=0),
  photo_count INTEGER CHECK(photo_count>=0), published_at TEXT,
  collected_at TEXT NOT NULL, project_id TEXT REFERENCES dim_projects(project_id),
  source_file TEXT NOT NULL, summary TEXT,
  takeaways_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(takeaways_json)),
  raw_metrics_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_metrics_json)),
  UNIQUE(platform,source_url)
) STRICT;
CREATE TABLE fact_reference_metrics (
  ref_id TEXT NOT NULL REFERENCES dim_references(ref_id),
  metric TEXT NOT NULL, native_metric TEXT NOT NULL, unit TEXT NOT NULL,
  basis TEXT NOT NULL, value REAL, status TEXT NOT NULL,
  observed_at TEXT NOT NULL, snapshot_id TEXT NOT NULL, age_hours REAL,
  collection_method TEXT NOT NULL, source_file TEXT NOT NULL,
  PRIMARY KEY(ref_id,metric,basis,observed_at,snapshot_id),
  CHECK(status<>'ok' OR value IS NOT NULL), CHECK(age_hours IS NULL OR age_hours>=0)
) STRICT;
CREATE TABLE ref_tags (
  ref_id TEXT NOT NULL REFERENCES dim_references(ref_id),
  tag TEXT NOT NULL, PRIMARY KEY(ref_id,tag)
) STRICT;
CREATE TABLE reference_project_links (
  ref_id TEXT NOT NULL REFERENCES dim_references(ref_id),
  project_id TEXT NOT NULL REFERENCES dim_projects(project_id),
  PRIMARY KEY(ref_id,project_id)
) STRICT;
CREATE TABLE fact_ai_sessions (
  session_id TEXT PRIMARY KEY NOT NULL,
  source_session_id TEXT NOT NULL, parent_session_id TEXT,
  provider TEXT NOT NULL CHECK(provider IN('claude','codex','api')),
  source_type TEXT NOT NULL CHECK(source_type IN('claude_session','claude_subagent','claude_workflow','codex_session','credit_reservation')),
  model TEXT, agent_role TEXT, stage TEXT, usage_date_kst TEXT NOT NULL,
  project_id TEXT REFERENCES dim_projects(project_id), workflow_run_id TEXT, output_id TEXT,
  workspace_path TEXT, started_at TEXT, ended_at TEXT,
  duration_sec REAL CHECK(duration_sec>=0), turn_count INTEGER CHECK(turn_count>=0),
  uncached_input_tokens INTEGER CHECK(uncached_input_tokens>=0),
  cache_creation_tokens INTEGER CHECK(cache_creation_tokens>=0),
  cache_read_tokens INTEGER CHECK(cache_read_tokens>=0),
  output_tokens INTEGER CHECK(output_tokens>=0),
  total_tokens INTEGER CHECK(total_tokens>=0), input_equiv_tokens REAL CHECK(input_equiv_tokens>=0),
  tool_call_count INTEGER CHECK(tool_call_count>=0), tool_read_bytes INTEGER CHECK(tool_read_bytes>=0),
  error_count INTEGER CHECK(error_count>=0), retry_count INTEGER CHECK(retry_count>=0),
  source_file TEXT NOT NULL, usage_status TEXT NOT NULL,
  equiv_policy_id TEXT, cost_usd REAL CHECK(cost_usd>=0), cost_status TEXT NOT NULL,
  attribution_method TEXT NOT NULL,
  FOREIGN KEY(workflow_run_id,project_id) REFERENCES fact_workflow_runs(run_id,project_id),
  FOREIGN KEY(output_id,project_id) REFERENCES dim_outputs(output_id,project_id),
  CHECK(workflow_run_id IS NULL OR project_id IS NOT NULL),
  CHECK(output_id IS NULL OR project_id IS NOT NULL),
  CHECK(total_tokens IS NULL OR total_tokens=uncached_input_tokens+cache_creation_tokens+cache_read_tokens+output_tokens)
) STRICT;
CREATE TABLE dim_agent_runs (
  run_key TEXT PRIMARY KEY NOT NULL,
  run_kind TEXT NOT NULL CHECK(run_kind IN ('herdr_run','claude_workflow','reels_workflow','manual')),
  source_run_id TEXT,
  title TEXT NOT NULL,
  goal TEXT,
  status TEXT NOT NULL CHECK(status IN ('in_progress','completed','failed','blocked','unknown')),
  has_final_report INTEGER NOT NULL DEFAULT 0 CHECK(has_final_report IN (0,1)),
  open_questions_count INTEGER NOT NULL DEFAULT 0 CHECK(open_questions_count>=0),
  answered_questions_count INTEGER NOT NULL DEFAULT 0 CHECK(answered_questions_count>=0),
  review_file_count INTEGER NOT NULL DEFAULT 0 CHECK(review_file_count>=0),
  started_at TEXT,
  ended_at TEXT,
  date_basis TEXT NOT NULL CHECK(date_basis IN ('explicit','event_min_max','path_estimated','unknown')),
  project_id TEXT REFERENCES dim_projects(project_id),
  workflow_run_id TEXT,
  workspace_path TEXT,
  pr_url TEXT,
  source_file TEXT NOT NULL,
  FOREIGN KEY(workflow_run_id,project_id) REFERENCES fact_workflow_runs(run_id,project_id),
  CHECK(workflow_run_id IS NULL OR project_id IS NOT NULL)
) STRICT;
CREATE TABLE dim_agent_sessions (
  agent_session_id TEXT PRIMARY KEY NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('claude','codex','agy','reels','manual')),
  source_session_id TEXT NOT NULL,
  parent_source_session_id TEXT,
  session_kind TEXT NOT NULL CHECK(session_kind IN ('main','subagent','workflow_agent','guardian','manual')),
  model TEXT,
  agent_role TEXT,
  repo_key TEXT,
  run_key TEXT REFERENCES dim_agent_runs(run_key),
  project_id TEXT REFERENCES dim_projects(project_id),
  cwd_masked TEXT,
  git_branch TEXT,
  started_at TEXT,
  ended_at TEXT,
  attribution_method TEXT NOT NULL CHECK(attribution_method IN (
    'explicit_id','workspace_exact','first_prompt_run_path','unmatched','ambiguous'
  )),
  source_file TEXT NOT NULL,
  UNIQUE(provider, source_session_id)
) STRICT;
CREATE TABLE fact_agent_decisions (
  decision_id TEXT PRIMARY KEY NOT NULL,
  run_key TEXT REFERENCES dim_agent_runs(run_key),
  agent_session_id TEXT REFERENCES dim_agent_sessions(agent_session_id),
  project_id TEXT REFERENCES dim_projects(project_id),
  decision_num TEXT,
  source_kind TEXT NOT NULL CHECK(source_kind IN ('markdown_table','markdown_section','ask_user','cli_journal')),
  authority TEXT NOT NULL CHECK(authority IN ('cross_review','orchestrator_ops','human','unknown')),
  status TEXT NOT NULL CHECK(status IN ('decided','proposed','waiting_user','superseded','reverted','rejected')),
  issue TEXT NOT NULL,
  choice TEXT,
  alternatives TEXT,
  opinions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(opinions_json)),
  rationale TEXT,
  evidence_refs_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(evidence_refs_json)),
  rollback_plan TEXT,
  superseded_by_decision_id TEXT,
  was_reverted INTEGER CHECK(was_reverted IN (0,1)),
  reverted_reason TEXT,
  decided_at TEXT,
  decided_date_kst TEXT,
  date_basis TEXT NOT NULL CHECK(date_basis IN ('explicit','path_estimated','journal_received','unknown')),
  truncated INTEGER NOT NULL DEFAULT 0 CHECK(truncated IN (0,1)),
  source_locator TEXT NOT NULL,
  source_file TEXT NOT NULL
) STRICT;
CREATE TABLE fact_agent_failures (
  failure_id TEXT PRIMARY KEY NOT NULL,
  agent_session_id TEXT REFERENCES dim_agent_sessions(agent_session_id),
  run_key TEXT REFERENCES dim_agent_runs(run_key),
  project_id TEXT REFERENCES dim_projects(project_id),
  provider TEXT NOT NULL CHECK(provider IN ('claude','codex','agy','reels')),
  source_event_id TEXT NOT NULL,
  occurred_at TEXT,
  occurred_date_kst TEXT,
  failure_kind TEXT NOT NULL CHECK(failure_kind IN (
    'tool_error','command_failed','mcp_error','api_error',
    'workflow_failed','workflow_blocked','turn_aborted',
    'approval_denied','process_crash'
  )),
  classification TEXT NOT NULL CHECK(classification IN (
    'operational','test_or_validation','expected_or_noise',
    'cancelled','approval_denied','unknown'
  )),
  tool_or_component TEXT,
  repo_key TEXT,
  exit_code INTEGER,
  error_code TEXT,
  short_message TEXT NOT NULL,
  normalized_template TEXT NOT NULL,
  recurrence_key TEXT NOT NULL,
  source_locator TEXT NOT NULL,
  source_file TEXT NOT NULL
) STRICT;
CREATE TABLE fact_agent_failure_notes (
  note_id TEXT PRIMARY KEY NOT NULL,
  recurrence_key TEXT NOT NULL,
  normalized_template TEXT NOT NULL,
  message_redacted TEXT NOT NULL,
  tool_or_component TEXT,
  repo_key TEXT,
  error_code TEXT,
  root_cause TEXT,
  resolution TEXT,
  outcome TEXT NOT NULL CHECK(outcome IN ('fixed','workaround','did_not_work','obsolete','investigating')),
  run_key TEXT REFERENCES dim_agent_runs(run_key),
  project_id TEXT REFERENCES dim_projects(project_id),
  recorded_at TEXT NOT NULL,
  recorded_date_kst TEXT NOT NULL,
  recorded_by_provider TEXT NOT NULL CHECK(recorded_by_provider IN ('claude','codex','agy','manual')),
  source_session_id TEXT,
  source_file TEXT NOT NULL
) STRICT;
CREATE TABLE unstructured_docs (
  rowid INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL UNIQUE,
  entity_type TEXT NOT NULL CHECK(entity_type IN('owned_project','owned_reel','owned_blog','owned_clip','owned_youtube','owned_content','reference_reel','reference_blog','review_note','agent_run','agent_decision','agent_failure_sig','agent_failure_note')),
  entity_id TEXT NOT NULL, project_id TEXT REFERENCES dim_projects(project_id),
  channel TEXT NOT NULL, ownership TEXT NOT NULL CHECK(ownership IN('owned','reference','agent')),
  title TEXT NOT NULL, body TEXT NOT NULL, tags TEXT NOT NULL,
  source_path TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK((entity_type LIKE 'owned_%' AND ownership='owned') OR
        (entity_type LIKE 'reference_%' AND ownership='reference') OR
        (entity_type LIKE 'agent_%' AND ownership='agent') OR entity_type='review_note')
) STRICT;
CREATE VIRTUAL TABLE unstructured_docs_fts USING fts5(
  title,body,tags,content='unstructured_docs',content_rowid='rowid',tokenize='trigram'
);
CREATE TABLE agents_tables (
  table_name TEXT PRIMARY KEY NOT NULL, layer TEXT NOT NULL, grain TEXT NOT NULL,
  description TEXT NOT NULL, primary_key TEXT NOT NULL,
  refresh_source TEXT NOT NULL, sample_question TEXT NOT NULL
) STRICT;
CREATE TABLE agents_columns (
  table_name TEXT NOT NULL REFERENCES agents_tables(table_name), column_name TEXT NOT NULL,
  data_type TEXT NOT NULL, semantics TEXT NOT NULL, unit TEXT,
  nullable INTEGER NOT NULL CHECK(nullable IN(0,1)), example_value TEXT,
  PRIMARY KEY(table_name,column_name)
) STRICT;
CREATE TABLE agents_joins (
  left_table TEXT NOT NULL REFERENCES agents_tables(table_name),
  right_table TEXT NOT NULL REFERENCES agents_tables(table_name), join_sql TEXT NOT NULL,
  cardinality TEXT NOT NULL, description TEXT NOT NULL,
  PRIMARY KEY(left_table,right_table,join_sql)
) STRICT;
CREATE TABLE agents_metrics (
  metric_name TEXT PRIMARY KEY NOT NULL, formula_sql TEXT NOT NULL,
  source_sql TEXT NOT NULL,
  denominator TEXT NOT NULL, caveat TEXT NOT NULL,
  owner_table TEXT NOT NULL REFERENCES agents_tables(table_name)
) STRICT;
CREATE TABLE agents_queries (
  query_id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, intent TEXT NOT NULL,
  sql_template TEXT NOT NULL, tags TEXT NOT NULL CHECK(json_valid(tags))
) STRICT;
CREATE INDEX content_metric_lookup ON fact_content_metrics(content_key,basis,observed_at DESC);
CREATE INDEX ref_metric_lookup ON fact_reference_metrics(ref_id,basis,observed_at DESC);
CREATE INDEX content_cohort ON dim_content_items(platform,channel,topic,hook_family);
CREATE INDEX reference_cohort ON dim_references(platform,channel,topic,hook_family);
CREATE INDEX ai_project ON fact_ai_sessions(project_id,usage_date_kst);
CREATE INDEX ai_run ON fact_ai_sessions(workflow_run_id);
CREATE INDEX ai_pattern ON fact_ai_sessions(usage_date_kst,model,agent_role,stage);
CREATE INDEX idx_fact_agent_failures_recurrence_key ON fact_agent_failures(recurrence_key);
CREATE INDEX idx_fact_agent_failures_agent_session_id ON fact_agent_failures(agent_session_id);
CREATE INDEX idx_fact_agent_failures_occurred_date_kst ON fact_agent_failures(occurred_date_kst);
CREATE INDEX idx_fact_agent_failure_notes_recurrence_key ON fact_agent_failure_notes(recurrence_key);
CREATE INDEX idx_fact_agent_decisions_run_key ON fact_agent_decisions(run_key);
CREATE INDEX idx_fact_agent_decisions_status ON fact_agent_decisions(status);
CREATE INDEX idx_dim_agent_sessions_run_key ON dim_agent_sessions(run_key);
CREATE INDEX idx_dim_agent_sessions_repo_key ON dim_agent_sessions(repo_key);
CREATE INDEX docs_filter ON unstructured_docs(channel,ownership,entity_type);
PRAGMA user_version=${SCHEMA_VERSION};
`;
import { z } from "zod";
import { referenceIdentity } from "./identity";
const timestamp = z.iso
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString());
const text = z.string().max(1_048_576).nullable().optional();
const count = z.number().int().nonnegative().safe().nullable().optional();
export const referenceSchema = z
  .object({
    channel: z.enum(["reels", "blog", "youtube", "clip"]),
    platform: z.enum(["instagram", "naver_blog", "youtube", "naver_clip"]),
    source_url: z.string().max(8192),
    source_file: z.string().optional(),
    collected_at: timestamp,
    creator_handle: text,
    title: text,
    topic: text,
    hook_family: text,
    hook_text: text,
    structure_pattern: text,
    cta_type: text,
    language: text,
    summary: text,
    duration_sec: z.number().nonnegative().nullable().optional(),
    word_count: count,
    photo_count: count,
    published_at: timestamp.nullable().optional(),
    project_id: text,
    takeaways_json: z.array(z.string()).optional(),
    raw_metrics_json: z.record(z.string(), z.unknown()).optional(),
    tags: z.array(z.string().max(256)).max(100).optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (
      {
        instagram: "reels",
        naver_blog: "blog",
        youtube: "youtube",
        naver_clip: "clip",
      }[r.platform] !== r.channel
    )
      ctx.addIssue({ code: "custom", message: "Channel/platform mismatch." });
    try {
      const id = referenceIdentity(r.source_url);
      if (id.platform !== "unknown" && id.platform !== r.platform)
        throw new Error();
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid public content URL." });
    }
  });
export const metricSchema = z
  .object({
    metric: z.string().min(1),
    native_metric: z.string().min(1),
    source_file: z.string().optional(),
    unit: z.string().min(1),
    basis: z.string().min(1),
    value: z.number().finite().nullable(),
    status: z.string().min(1),
    observed_at: timestamp,
    collection_method: z.string().min(1),
    age_hours: z.number().nonnegative().nullable().optional(),
  })
  .strict()
  .superRefine((m, ctx) => {
    if (
      (m.status === "ok" && m.value === null) ||
      (m.unit === "count" && m.value !== null && m.value < 0)
    )
      ctx.addIssue({ code: "custom", message: "Invalid metric value/status." });
  });
export const ingestSchema = z
  .object({
    schema_version: z.literal(1),
    event_id: z.string().min(1).max(256).optional(),
    reference: referenceSchema,
    metrics: z.array(metricSchema).max(1000).default([]),
  })
  .strict()
  .superRefine((input, ctx) => {
    const keys = new Set<string>();
    for (const m of input.metrics) {
      const key = JSON.stringify([m.metric, m.basis, m.observed_at]);
      if (keys.has(key))
        ctx.addIssue({
          code: "custom",
          message: "Duplicate metric observation in one event.",
        });
      keys.add(key);
    }
  });
export type ReferenceInput = z.infer<typeof ingestSchema>;

const agentText = z.string().max(1024 * 1024);
export const agentEventSchema = z
  .object({
    event_type: z.enum(["decision", "decision_supersede", "failure_note"]),
    event_id: z.string().min(1).max(256).optional(),
    issue: agentText.optional(),
    choice: agentText.nullable().optional(),
    alternatives: agentText.optional(),
    rationale: agentText.optional(),
    rollback_plan: agentText.optional(),
    opinions: z
      .array(z.object({ who: z.string().max(64), text: agentText }).strict())
      .max(32)
      .optional(),
    evidence_refs: z.array(z.string().max(4096)).max(64).optional(),
    run_key: z.string().min(1).max(1024).optional(),
    run_dir: z.string().max(4096).optional(),
    project_id: z.string().min(1).max(256).optional(),
    decision_num: z.string().max(64).optional(),
    authority: z
      .enum(["cross_review", "orchestrator_ops", "human", "unknown"])
      .optional(),
    status: z
      .enum([
        "decided",
        "proposed",
        "waiting_user",
        "superseded",
        "reverted",
        "rejected",
      ])
      .optional(),
    supersedes: z.string().min(1).max(2048).optional(),
    reverts: z.boolean().optional(),
    reverted_reason: agentText.optional(),
    message: agentText.optional(),
    message_redacted: agentText.optional(),
    tool_or_component: z.string().max(128).optional(),
    repo_key: z.string().max(256).optional(),
    error_code: z.string().max(128).optional(),
    exit_code: z.number().int().optional(),
    failure_kind: z
      .enum([
        "tool_error",
        "command_failed",
        "mcp_error",
        "api_error",
        "workflow_failed",
        "workflow_blocked",
        "turn_aborted",
        "approval_denied",
        "process_crash",
      ])
      .optional(),
    root_cause: agentText.optional(),
    resolution: agentText.optional(),
    outcome: z
      .enum([
        "fixed",
        "workaround",
        "did_not_work",
        "obsolete",
        "investigating",
      ])
      .optional(),
    recurrence_key: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    recorded_by_provider: z
      .enum(["claude", "codex", "agy", "manual"])
      .optional(),
    source_session_id: z.string().max(256).optional(),
  })
  .strict()
  .superRefine((v, c) => {
    const missing = (field: string, message = "required") =>
      c.addIssue({ code: "custom", path: [field], message });
    if (
      v.event_type === "failure_note" &&
      !(v.message?.trim() || v.message_redacted?.trim() || v.recurrence_key)
    )
      missing(
        "message",
        "required, unless a recurrence key names an earlier failure",
      );
    if (v.event_type === "decision" && !v.issue?.trim())
      missing("issue");
    if (v.event_type === "decision_supersede" && !v.supersedes)
      missing("supersedes");
    if (v.reverts && !v.supersedes) missing("supersedes", "required with reverts");
  });
