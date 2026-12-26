import path from "node:path";
import fs from "node:fs";
import { sessionId, outputId } from "./identity";
import { insert } from "./sqlite";
import type { DB, Row, UsageEvent } from "./types";
import type { ProjectContext } from "./readers/reels";
const normalized = (p: string) =>
  fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p);
const prefix = (a: string, b: string) => a === b || a.startsWith(b + path.sep);
type Attribution = {
  projectId: string | null;
  run: Row | undefined;
  method: string;
};
/** One immutable source context per build: normalize paths once and memoize attribution. */
export function createAttributor(ctx: ProjectContext) {
  const paths = new Map<string, string>();
  const normalize = (p: string) => {
    if (!paths.has(p)) paths.set(p, normalized(p));
    return paths.get(p)!;
  };
  const runs = ctx.runs
    .filter((r) => r.project_id && r.workspace)
    .map((run) => ({ run, workspace: normalize(run.workspace) }))
    .sort((a, b) => b.workspace.length - a.workspace.length);
  const resources = ctx.resources.map((r) => ({
    ...r,
    path: normalize(r.path),
  }));
  const byRun = new Map(ctx.runs.map((r) => [r.id, r]));
  const projects = new Set(ctx.projects.map((p) => p.id));
  const memo = new Map<string, Attribution>();
  const resolve = (e: UsageEvent): Attribution => {
    const explicitRun = e.runId ? byRun.get(e.runId) : undefined;
    if (!e.projectId && explicitRun?.project_id)
      return {
        projectId: explicitRun.project_id,
        run: explicitRun,
        method: "explicit_id",
      };
    if (e.projectId) {
      const known = projects.has(e.projectId);
      return {
        projectId: known ? e.projectId : null,
        run:
          known && explicitRun?.project_id === e.projectId
            ? explicitRun
            : undefined,
        method: known ? "explicit_id" : "unmatched",
      };
    }
    const cwd = e.cwd ? normalize(e.cwd) : null;
    if (!cwd) return { projectId: null, run: undefined, method: "unmatched" };
    const matches = runs.filter((r) => prefix(cwd, r.workspace));
    if (matches.length) {
      const longest = matches.filter(
        (r) => r.workspace.length === matches[0].workspace.length,
      );
      const ids = new Set(longest.map((r) => r.run.project_id));
      return {
        projectId: ids.size === 1 ? longest[0].run.project_id : null,
        run: longest.length === 1 ? longest[0].run : undefined,
        method: ids.size === 1 ? "workspace_exact" : "ambiguous",
      };
    }
    const matched = resources.filter((r) => prefix(cwd, r.path));
    const ids = new Set(matched.map((r) => r.projectId));
    return {
      projectId: ids.size === 1 ? matched[0].projectId : null,
      run: undefined,
      method:
        ids.size > 1
          ? "ambiguous"
          : ids.size === 1
            ? "explicit_map"
            : "unmatched",
    };
  };
  return (e: UsageEvent): Attribution => {
    const key = JSON.stringify([
      e.cwd ?? null,
      e.projectId ?? null,
      e.runId ?? null,
    ]);
    if (!memo.has(key)) memo.set(key, resolve(e));
    return memo.get(key)!;
  };
}
const attributors = new WeakMap<
  ProjectContext,
  ReturnType<typeof createAttributor>
>();
export function attribute(e: UsageEvent, ctx: ProjectContext) {
  if (!attributors.has(ctx)) attributors.set(ctx, createAttributor(ctx));
  return attributors.get(ctx)!(e);
}
export function aggregateUsage(
  db: DB,
  events: UsageEvent[],
  ctx: ProjectContext,
) {
  const attributeEvent = createAttributor(ctx);
  const groups = new Map<string, Row>(),
    seen = new Set<string>();
  for (const e of events) {
    const eventKey = `${e.provider}:${e.id}`;
    if (seen.has(eventKey)) continue;
    seen.add(eventKey);
    const a = attributeEvent(e),
      date = new Date(new Date(e.timestamp).getTime() + 9 * 3600_000)
        .toISOString()
        .slice(0, 10);
    const complete = e.tokens.every((t) => t !== null),
      status = complete ? (e.status ?? "complete") : "partial";
    const run = a.run,
      output =
        run?.channel && a.projectId ? outputId(a.projectId, run.channel) : null;
    const id = sessionId([
      e.provider,
      e.session,
      e.model ?? null,
      e.role ?? null,
      e.stage ?? null,
      date,
      a.projectId,
      run?.id ?? null,
      output,
      status,
    ]);
    const row = groups.get(id) ?? {
      session_id: id,
      source_session_id: e.session,
      parent_session_id: e.parent,
      provider: e.provider,
      source_type: e.sourceType,
      model: e.model,
      agent_role: e.role,
      stage: e.stage,
      usage_date_kst: date,
      project_id: a.projectId,
      workflow_run_id: run?.id,
      output_id: output,
      workspace_path: e.cwd,
      started_at: e.timestamp,
      ended_at: e.timestamp,
      source_file: e.file,
      usage_status: status,
      equiv_policy_id: "input-equivalent-v1",
      cost_status: e.costStatus ?? "unknown",
      attribution_method: a.method,
    };
    const add = (key: string, n: number | null | undefined) => {
      if (n != null) row[key] = (row[key] ?? 0) + n;
    };
    [
      "uncached_input_tokens",
      "cache_creation_tokens",
      "cache_read_tokens",
      "output_tokens",
    ].forEach((k, i) => add(k, e.tokens[i]));
    if (complete) {
      add(
        "total_tokens",
        e.tokens.reduce<number>((n, t) => n + t!, 0),
      );
      add(
        "input_equiv_tokens",
        e.tokens[0]! +
          1.25 * e.tokens[1]! +
          0.1 * e.tokens[2]! +
          5 * e.tokens[3]!,
      );
    }
    add("turn_count", e.turns);
    add("tool_call_count", e.tools);
    add("tool_read_bytes", e.readBytes);
    add("error_count", e.errors);
    add("retry_count", e.retries);
    add("cost_usd", e.cost);
    row.started_at = [row.started_at, e.timestamp].sort()[0];
    row.ended_at = [row.ended_at, e.timestamp].sort().at(-1);
    row.duration_sec =
      (new Date(row.ended_at).getTime() - new Date(row.started_at).getTime()) /
      1000;
    groups.set(id, row);
  }
  for (const row of groups.values()) insert(db, "fact_ai_sessions", row);
  return groups.size;
}
