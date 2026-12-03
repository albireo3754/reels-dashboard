import type { DB } from "./types";
import { meta } from "./sqlite";

// Increment when reader or catalog semantics change and existing warehouses need rebuilding.
export const CURRENT_SEMANTICS_REVISION = 2;

export function readWarehouseCoverage(db: DB) {
  const tokens = db.prepare(`SELECT provider, count(*) AS segments,
    coalesce(sum(total_tokens),0) AS total_tokens,
    coalesce(sum(CASE WHEN project_id IS NULL THEN total_tokens ELSE 0 END),0) AS unattributed_tokens,
    sum(CASE WHEN turn_count IS NULL THEN 1 ELSE 0 END) AS null_turn_segments,
    sum(CASE WHEN usage_status<>'complete' THEN 1 ELSE 0 END) AS non_complete_segments
    FROM fact_ai_sessions GROUP BY provider ORDER BY provider`).all().map((r) => {
    const total = Number(r.total_tokens), unattributed = Number(r.unattributed_tokens);
    return {
      provider: String(r.provider), segments: Number(r.segments),
      total_tokens: total, unattributed_tokens: unattributed,
      unattributed_pct: total > 0 ? Math.round(unattributed / total * 1000) / 10 : null,
      null_turn_segments: Number(r.null_turn_segments),
      non_complete_segments: Number(r.non_complete_segments),
    };
  });
  const metrics = db.prepare(`SELECT c.platform, count(*) AS items,
    sum((SELECT count(*) FROM fact_content_metrics m WHERE m.content_key=c.content_key)) AS metric_rows
    FROM dim_content_items c GROUP BY c.platform ORDER BY c.platform`).all().map((r) => ({
      platform: String(r.platform), items: Number(r.items), metric_rows: Number(r.metric_rows),
    }));
  const benchmark = {
    comparable: 0, small_sample: 0, no_comparable_reference: 0, age_unknown_or_outside_window: 0,
  };
  for (const r of db.prepare(`SELECT comparison_status, count(*) AS n
    FROM v_agents_content_benchmark GROUP BY comparison_status`).all()) {
    const status = String(r.comparison_status) as keyof typeof benchmark;
    if (Object.hasOwn(benchmark, status)) benchmark[status] = Number(r.n);
  }
  const limits: string[] = [];
  for (const t of tokens)
    if (t.total_tokens > 0 && t.unattributed_tokens / t.total_tokens >= 0.5)
      limits.push(`tokens_mostly_unattributed:${t.provider}`);
  for (const m of metrics)
    if (m.items > 0 && m.metric_rows === 0) limits.push(`no_metrics:${m.platform}`);
  if (benchmark.comparable === 0 && (
    metrics.some((m) => m.items > 0) || Object.values(benchmark).some((n) => n > 0)
  )) limits.push("benchmark_no_comparable");
  if (tokens.some((t) => t.non_complete_segments > 0)) limits.push("partial_usage_present");
  const rev = Number(meta(db, "semantics_revision") ?? 0);
  if (!Number.isFinite(rev) || rev < CURRENT_SEMANTICS_REVISION)
    limits.push("rebuild_recommended");
  return { scope: "configured_sources_only" as const, tokens, metrics, benchmark, limits };
}
