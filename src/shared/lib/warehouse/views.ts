export const VIEWS = `CREATE VIEW v_content_metric_latest AS
SELECT * FROM (
 SELECT m.*,row_number() OVER(
  PARTITION BY content_key,metric,basis ORDER BY observed_at DESC,snapshot_id DESC
 ) AS rn FROM fact_content_metrics m
) WHERE rn=1;
CREATE VIEW v_reference_metric_latest AS
SELECT * FROM (
 SELECT m.*,row_number() OVER(
  PARTITION BY ref_id,metric,basis ORDER BY observed_at DESC,snapshot_id DESC
 ) AS rn FROM fact_reference_metrics m
) WHERE rn=1;

CREATE VIEW v_agents_content_benchmark AS
WITH owned AS (
 SELECT c.content_key,c.project_id,c.title,c.platform,c.channel,c.topic,c.hook_family,
        m.metric,m.unit,m.basis,m.value,m.observed_at,m.snapshot_id,m.age_hours,
        CASE WHEN m.age_hours BETWEEN 1 AND 3 THEN '02h'
             WHEN m.age_hours BETWEEN 20 AND 28 THEN '24h'
             WHEN m.age_hours BETWEEN 42 AND 54 THEN '48h'
             WHEN m.age_hours BETWEEN 156 AND 180 THEN '07d' END AS cohort
 FROM dim_content_items c JOIN fact_content_metrics m USING(content_key)
 WHERE m.status='ok' AND m.value IS NOT NULL
), ranked_owned AS (
 SELECT *,row_number() OVER(PARTITION BY content_key,metric,unit,basis,cohort
  ORDER BY abs(age_hours - CASE cohort WHEN '02h' THEN 2 WHEN '24h' THEN 24
    WHEN '48h' THEN 48 WHEN '07d' THEN 168 END),observed_at DESC,snapshot_id DESC) AS owned_rank
 FROM owned
), refs AS (
 SELECT r.ref_id,r.platform,r.channel,r.topic,r.hook_family,
        m.metric,m.unit,m.basis,m.value,m.observed_at,m.snapshot_id,
        CASE WHEN m.age_hours BETWEEN 1 AND 3 THEN '02h'
             WHEN m.age_hours BETWEEN 20 AND 28 THEN '24h'
             WHEN m.age_hours BETWEEN 42 AND 54 THEN '48h'
             WHEN m.age_hours BETWEEN 156 AND 180 THEN '07d' END AS cohort
 FROM dim_references r JOIN fact_reference_metrics m USING(ref_id)
 WHERE m.status='ok' AND m.value IS NOT NULL
), ranked_refs AS (
 SELECT *,row_number() OVER(PARTITION BY ref_id,metric,unit,basis,cohort
  ORDER BY observed_at DESC,snapshot_id DESC) AS rn FROM refs WHERE cohort IS NOT NULL
), bench AS (
 SELECT platform,channel,topic,hook_family,metric,unit,basis,cohort,
        count(*) AS benchmark_n,avg(value) AS reference_mean,
        min(observed_at) AS reference_oldest_at,max(observed_at) AS reference_newest_at
 FROM ranked_refs WHERE rn=1
 GROUP BY platform,channel,topic,hook_family,metric,unit,basis,cohort
)
SELECT o.content_key,o.project_id,o.title,o.platform,o.channel,o.topic,o.hook_family,
 o.metric,o.unit,o.basis,o.value,o.observed_at,o.snapshot_id,o.age_hours,o.cohort,b.benchmark_n,b.reference_mean,b.reference_oldest_at,b.reference_newest_at,
 CASE WHEN b.benchmark_n>=3 THEN o.value/NULLIF(b.reference_mean,0) END AS relative_to_reference,
 CASE WHEN o.cohort IS NULL THEN 'age_unknown_or_outside_window'
      WHEN b.benchmark_n IS NULL THEN 'no_comparable_reference'
      WHEN b.benchmark_n<3 THEN 'small_sample' ELSE 'comparable' END AS comparison_status
FROM ranked_owned o LEFT JOIN bench b ON o.platform=b.platform AND o.channel=b.channel
 AND o.topic IS b.topic AND o.hook_family IS b.hook_family AND o.metric=b.metric
 AND o.unit=b.unit AND o.basis=b.basis AND o.cohort=b.cohort
WHERE o.owned_rank=1;

CREATE VIEW v_agents_project_cost_roi AS
WITH usage AS (
 SELECT project_id,count(DISTINCT provider||':'||source_session_id) AS session_count,
  sum(turn_count) AS turn_count,sum(uncached_input_tokens) AS uncached_input_tokens,
  sum(cache_creation_tokens) AS cache_creation_tokens,sum(cache_read_tokens) AS cache_read_tokens,
  sum(output_tokens) AS output_tokens,sum(total_tokens) AS total_tokens,
  sum(input_equiv_tokens) AS input_equiv_tokens,
  sum(CASE WHEN usage_status<>'complete' THEN 1 ELSE 0 END) AS incomplete_segments,
  sum(CASE WHEN cost_status IN('settled','estimated') THEN cost_usd END) AS cost_usd,
  sum(CASE WHEN cost_status NOT IN('settled','estimated') THEN 1 ELSE 0 END) AS unpriced_segments
 FROM fact_ai_sessions GROUP BY project_id
), model_counts AS (
 SELECT project_id,coalesce(model,'unknown') AS model,count(*) AS segments,sum(total_tokens) AS tokens
 FROM fact_ai_sessions GROUP BY project_id,model
), models AS (
 SELECT project_id,json_group_array(json_object('model',model,'segments',segments,'tokens',tokens)) AS model_distribution
 FROM model_counts GROUP BY project_id
), runs AS (
 SELECT *,row_number() OVER(PARTITION BY project_id ORDER BY updated_at DESC,run_id DESC) AS rn
 FROM fact_workflow_runs
), perf AS (
 SELECT c.project_id,json_group_array(json_object('content_key',c.content_key,
  'platform',c.platform,'channel',c.channel,'metric',m.metric,'basis',m.basis,
  'unit',m.unit,'value',m.value,'status',m.status,'observed_at',m.observed_at)) AS published_metrics
 FROM dim_content_items c JOIN v_content_metric_latest m USING(content_key)
 GROUP BY c.project_id
)
SELECT p.project_id,p.title,p.stage AS project_stage,r.run_id AS latest_run_id,
 r.status AS workflow_status,r.stage AS workflow_stage,r.waiting_on,
 u.session_count,u.turn_count,u.uncached_input_tokens,u.cache_creation_tokens,u.cache_read_tokens,
 u.output_tokens,u.total_tokens,u.input_equiv_tokens,u.incomplete_segments,u.cost_usd,u.unpriced_segments,
 coalesce(md.model_distribution,'[]') AS model_distribution,
 coalesce(perf.published_metrics,'[]') AS published_metrics,
 NULL AS financial_roi,'revenue_not_collected' AS roi_status
FROM dim_projects p LEFT JOIN usage u USING(project_id)
LEFT JOIN models md USING(project_id) LEFT JOIN runs r ON r.project_id=p.project_id AND r.rn=1
LEFT JOIN perf USING(project_id);

CREATE VIEW v_agents_reference_playbook AS
WITH tags AS (
 SELECT ref_id,json_group_array(tag) AS tags_json FROM ref_tags GROUP BY ref_id
), metrics AS (
 SELECT ref_id,json_group_array(json_object('metric',metric,'basis',basis,'unit',unit,
  'value',value,'status',status,'observed_at',observed_at,'age_hours',age_hours)) AS metrics_json
 FROM v_reference_metric_latest GROUP BY ref_id
)
SELECT r.*,coalesce(t.tags_json,'[]') AS tags_json,coalesce(m.metrics_json,'[]') AS metrics_json
FROM dim_references r LEFT JOIN tags t USING(ref_id) LEFT JOIN metrics m USING(ref_id);

CREATE VIEW v_agents_ai_usage_patterns AS
SELECT usage_date_kst,provider,coalesce(model,'unknown') AS model,
 coalesce(agent_role,'unknown') AS agent_role,coalesce(stage,'unknown') AS stage,
 count(DISTINCT source_session_id) AS session_count,sum(turn_count) AS turn_count,
 sum(uncached_input_tokens) AS uncached_input_tokens,sum(cache_creation_tokens) AS cache_creation_tokens,
 sum(cache_read_tokens) AS cache_read_tokens,sum(output_tokens) AS output_tokens,
 sum(total_tokens) AS total_tokens,sum(input_equiv_tokens) AS input_equiv_tokens,
 1.0*sum(CASE WHEN usage_status='complete' THEN cache_read_tokens END)/
 NULLIF(sum(CASE WHEN usage_status='complete' THEN uncached_input_tokens+cache_creation_tokens+cache_read_tokens END),0) AS cache_read_ratio,
 sum(CASE WHEN usage_status<>'complete' THEN 1 ELSE 0 END) AS incomplete_segments,
 sum(tool_call_count) AS tool_call_count,sum(tool_read_bytes) AS tool_read_bytes,
 sum(error_count) AS error_count,sum(retry_count) AS retry_count
FROM fact_ai_sessions
GROUP BY usage_date_kst,provider,model,agent_role,stage;

CREATE VIEW v_agents_failure_signatures AS
WITH observations AS (
 SELECT f.* FROM fact_agent_failures f LEFT JOIN dim_agent_sessions s USING(agent_session_id)
 WHERE coalesce(s.session_kind,'main')<>'guardian'
), totals AS (
 SELECT recurrence_key,COUNT(*) occurrence_count,COUNT(DISTINCT agent_session_id) distinct_sessions,
 COUNT(DISTINCT run_key) distinct_runs,MIN(occurred_at) first_seen_at,MAX(occurred_at) last_seen_at
 FROM observations GROUP BY recurrence_key
), samples AS (
 SELECT *,ROW_NUMBER() OVER(PARTITION BY recurrence_key ORDER BY occurred_at DESC,failure_id DESC) sample_rank FROM observations
), repos AS (
 SELECT recurrence_key,repo_key,ROW_NUMBER() OVER(PARTITION BY recurrence_key ORDER BY COUNT(*) DESC,MAX(occurred_at) DESC,repo_key) repo_rank
 FROM observations WHERE repo_key IS NOT NULL GROUP BY recurrence_key,repo_key
), notes AS (
 SELECT recurrence_key,COUNT(*) note_count,SUM(outcome='did_not_work') did_not_work_count FROM fact_agent_failure_notes GROUP BY recurrence_key
), solutions AS (
 SELECT *,ROW_NUMBER() OVER(PARTITION BY recurrence_key ORDER BY recorded_at DESC,note_id DESC) note_rank
 FROM fact_agent_failure_notes WHERE outcome IN ('fixed','workaround')
)
SELECT t.recurrence_key,s.failure_kind,s.classification,s.tool_or_component,r.repo_key,s.error_code,s.exit_code,
 s.normalized_template,t.occurrence_count,t.distinct_sessions,t.distinct_runs,t.first_seen_at,t.last_seen_at,
 s.short_message sample_message,coalesce(n.note_count,0) note_count,coalesce(n.did_not_work_count,0) did_not_work_count,
 x.outcome latest_outcome,x.root_cause latest_root_cause,x.resolution latest_resolution,x.recorded_at latest_note_at
FROM totals t JOIN samples s ON s.recurrence_key=t.recurrence_key AND s.sample_rank=1
LEFT JOIN repos r ON r.recurrence_key=t.recurrence_key AND r.repo_rank=1
LEFT JOIN notes n ON n.recurrence_key=t.recurrence_key
LEFT JOIN solutions x ON x.recurrence_key=t.recurrence_key AND x.note_rank=1;
CREATE VIEW v_agents_decision_history AS
SELECT d.decision_id,d.run_key,r.title run_title,r.status run_status,r.has_final_report,d.decision_num,d.source_kind,
 d.authority,d.status,d.was_reverted,d.issue,d.choice,d.alternatives,d.opinions_json,d.rationale,d.rollback_plan,
 d.reverted_reason,d.superseded_by_decision_id,d.decided_at,d.decided_date_kst,d.truncated,d.source_locator,d.source_file
FROM fact_agent_decisions d LEFT JOIN dim_agent_runs r USING(run_key);
`;
