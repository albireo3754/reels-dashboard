/** Table-specific meanings override generic column names in the stored catalog. */
export const COLUMN_SEMANTICS_OVERRIDES: Readonly<Record<string, string>> = {
  "dim_references.word_count":
    "Body text character count including whitespace (Unicode code points), not English word count",
  "dim_references.photo_count":
    "Image elements inside blog photo components se-image/se-imageStrip/se-imageGroup; excludes maps, stickers and OG links; may differ from unique downloaded files. Unidentifiable classes preserve prior seed values",
  "dim_references.source_file":
    "Private provenance locator supplied by the reference input, otherwise its import/journal file; linked restoration may replace it with the structure file",
  "fact_ai_sessions.turn_count":
    "Observed completed end_turn count; tool_use-ending subagents usually remain NULL. Not a count of executions or all assistant messages",
  "fact_ai_sessions.total_tokens":
    "Sum of uncached input, cache creation, cache read and output for observations with all four components known; missing components leave the total NULL, not zero",
  "fact_ai_sessions.usage_status":
    "Observation coverage: complete, partial, date_estimated or unsupported; non-complete does not necessarily mean zero usage. Credit events can be partial without token observations",
  "fact_ai_sessions.attribution_method":
    "Project attribution: explicit_id, then longest matching run workspace (workspace_exact), then resource path (explicit_map); ambiguous/unmatched retain NULL project_id",
  "fact_ai_sessions.cost_status":
    "unknown/reserved/settled/estimated; reserved money is pending. Only settled or estimated contributes to project costs; tokens are not inferred from credits",
  "v_agents_ai_usage_patterns.incomplete_segments":
    "Segments whose usage_status is not complete, including partial/date_estimated/unsupported; observed component sums can differ from total_tokens/input_equiv_tokens",
  "v_agents_ai_usage_patterns.session_count":
    "Distinct physical source_session_id within this provider/day/model/role/stage group; sessions spanning groups are counted in each, so group counts are not additive",
  "v_agents_ai_usage_patterns.total_tokens":
    "Sum of totals from observations with all four token components known. Component columns sum individually observed values; when incomplete_segments>0 their sum can differ from total_tokens/input_equiv_tokens",
  "v_agents_project_cost_roi.roi_status":
    "revenue_not_collected: financial_roi is NULL. Performance and input-equivalent usage describe cost context, not financial return",
  "v_agents_project_cost_roi.total_tokens":
    "Project-attributed sum of totals with all four token components known; component columns sum individually observed values. With incomplete_segments>0 their sum can differ from total_tokens/input_equiv_tokens; unattributed usage is excluded",
  "v_agents_content_benchmark.comparison_status":
    "comparable requires >=3 distinct same-platform/channel/topic/hook/metric/unit/basis/age-cohort references; small_sample is 1-2, no_comparable_reference is none, age_unknown_or_outside_window has no cohort",
  "v_agents_content_benchmark.age_hours":
    "Observed publication age in hours, never inferred; windows 1-3,20-28,42-54,156-180 map to 02h/24h/48h/07d. NULL/outside is not comparable; select nearest center, latest observation on ties",
};
