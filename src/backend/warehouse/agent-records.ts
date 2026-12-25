import os from "node:os";
import path from "node:path";
import { hash } from "./identity";
import { iso, type Row, type DB } from "./types";
import { redact, safeText } from "./redact";
import { normalizeFailure, repoKey, dateKst } from "./agent-normalize";
import { insert, rows } from "./sqlite";
import { document } from "./readers/references";
export type KnownRun = { directory: string; run_key: string };
export function runKey(directory: string) {
  const full = path.resolve(directory),
    relative = path.relative(os.homedir(), full);
  return `herdr:${!relative.startsWith("..") && !path.isAbsolute(relative) ? relative : path.basename(full) + "-" + hash(full).slice(0, 8)}`;
}
export function attribution(
  cwd: string | undefined,
  prompt: string | undefined,
  known: KnownRun[],
  explicit?: string,
) {
  const matches = (text: string) =>
    known.filter((r) =>
      [r.directory, redact(r.directory)].some((p) => {
        let start = 0;
        while ((start = text.indexOf(p, start)) >= 0) {
          const before = text[start - 1],
            after = text[start + p.length];
          if (
            (!before || /[\s`'"(<=>]/.test(before)) &&
            (!after || /[\s/`'"),.;:<>]/.test(after))
          )
            return true;
          start += p.length;
        }
        return false;
      }),
    );
  let hits = explicit
    ? known.filter((r) => r.run_key === explicit || r.directory === explicit)
    : [];
  let method = "explicit_id";
  if (!hits.length) {
    hits = cwd
      ? known
          .filter(
            (r) =>
              cwd === r.directory || cwd.startsWith(r.directory + path.sep),
          )
          .sort((a, b) => b.directory.length - a.directory.length)
      : [];
    method = "workspace_exact";
    if (hits.length)
      hits = hits.filter(
        (r) => r.directory.length === hits[0].directory.length,
      );
  }
  if (!hits.length) {
    hits = prompt ? matches(prompt) : [];
    method = "first_prompt_run_path";
  }
  return {
    run_key: hits.length === 1 ? hits[0].run_key : null,
    attribution_method:
      hits.length === 1 ? method : hits.length ? "ambiguous" : "unmatched",
  };
}
export function actualPrompt(text: string) {
  return (
    Boolean(text.trim()) &&
    !/^\s*(?:<hc\s+from=|# AGENTS\.md instructions|<INSTRUCTIONS>|<environment_context>|You are reviewing|You are an approval|Approval request|The following is a transcript)/i.test(
      text,
    ) &&
    !/\b(?:codex-auto-review|approval replay)\b/i.test(text.slice(0, 500))
  );
}
export function agentSession(
  provider: string,
  sid: string,
  file: string,
  data: Row = {},
  known: KnownRun[] = [],
  prompt?: string,
): Row {
  return {
    agent_session_id: hash([provider, sid]),
    provider,
    source_session_id: sid,
    parent_source_session_id: data.parent ?? null,
    session_kind: data.kind ?? "main",
    model: data.model ? redact(String(data.model)) : null,
    agent_role: data.role ? redact(String(data.role)) : null,
    repo_key: repoKey(data.cwd, data.repository_url),
    ...attribution(data.cwd, prompt, known, data.explicit),
    project_id: null,
    cwd_masked: data.cwd ? redact(data.cwd) : null,
    git_branch: data.branch ? redact(data.branch) : null,
    started_at: iso(data.started_at),
    ended_at: iso(data.ended_at),
    source_file: redact(file),
  };
}
export function failureRecord(
  provider: string,
  sid: string | null,
  event: string,
  file: string,
  locator: string,
  data: Row,
): Row {
  const occurred_at = iso(data.timestamp);
  return {
    failure_id: hash([provider, sid, event]),
    agent_session_id: sid ? hash([provider, sid]) : null,
    run_key: data.run_key ?? null,
    project_id: data.project_id ?? null,
    provider,
    source_event_id: event,
    occurred_at,
    occurred_date_kst: dateKst(occurred_at),
    ...normalizeFailure(data),
    repo_key: data.repo_key ?? null,
    source_locator: locator,
    source_file: redact(file),
  };
}
export function decisionRecord(input: Row): Row {
  const out: Row = {
    run_key: null,
    agent_session_id: null,
    project_id: null,
    decision_num: null,
    source_kind: "cli_journal",
    authority: "unknown",
    status: "decided",
    choice: null,
    alternatives: null,
    rationale: null,
    rollback_plan: null,
    superseded_by_decision_id: null,
    was_reverted: null,
    reverted_reason: null,
    decided_at: null,
    decided_date_kst: null,
    date_basis: "unknown",
    truncated: 0,
    opinions_json: "[]",
    evidence_refs_json: "[]",
    ...input,
  };
  for (const key of [
    "issue",
    "choice",
    "alternatives",
    "rationale",
    "rollback_plan",
    "reverted_reason",
  ])
    if (out[key] != null) {
      const safe = safeText(out[key], key === "issue" ? 320 : 2000);
      out[key] = safe.text;
      if (safe.truncated) out.truncated = 1;
    }
  out.opinions_json = JSON.stringify(
    JSON.parse(out.opinions_json).map((v: Row) => {
      const safe = safeText(v.text);
      if (safe.truncated) out.truncated = 1;
      return { who: safeText(v.who, 64).text, text: safe.text };
    }),
  );
  out.evidence_refs_json = JSON.stringify(
    JSON.parse(out.evidence_refs_json).map((s: string) =>
      redact(s).replace(/(https?:\/\/[^?\s#]+)[?#].*$/, "$1"),
    ),
  );
  out.source_file = redact(out.source_file);
  out.source_locator = safeText(out.source_locator, 1024).text;
  return out;
}
export function persistAgentResults(
  db: DB,
  result: { agentRuns?: Row[]; agentSessions: Row[]; agentFailures: Row[] },
) {
  for (const r of result.agentRuns ?? [])
    insert(db, "dim_agent_runs", r, "INSERT OR IGNORE");
  for (const s of result.agentSessions)
    insert(db, "dim_agent_sessions", s, "INSERT OR IGNORE");
  for (const f of result.agentFailures)
    insert(db, "fact_agent_failures", f, "INSERT OR IGNORE");
}
export function indexAgentDocuments(db: DB) {
  db.exec("DELETE FROM unstructured_docs WHERE ownership='agent'");
  const add = (
    type: string,
    id: string,
    title: string,
    body: unknown[],
    r: Row,
    at: string | null,
  ) =>
    document(db, {
      doc_id: `${type}:${id}`,
      entity_type: type,
      entity_id: id,
      project_id: r.project_id ?? null,
      channel: "agent",
      ownership: "agent",
      title: safeText(title, 320).text,
      body: safeText(body.filter(Boolean).join("\n"), 2048).text,
      tags: "",
      source_path: r.source_file ?? "",
      updated_at: at ?? new Date(0).toISOString(),
    });
  for (const r of rows(db, "dim_agent_runs"))
    add(
      "agent_run",
      r.run_key,
      r.title,
      [r.goal],
      r,
      r.ended_at ?? r.started_at,
    );
  for (const r of rows(db, "fact_agent_decisions"))
    add(
      "agent_decision",
      r.decision_id,
      r.issue,
      [r.choice, r.rationale, r.opinions_json, r.rollback_plan],
      r,
      r.decided_at,
    );
  for (const r of rows(db, "fact_agent_failure_notes"))
    add(
      "agent_failure_note",
      r.note_id,
      r.normalized_template,
      [
        r.tool_or_component,
        r.error_code,
        r.message_redacted,
        r.root_cause,
        r.resolution,
        r.outcome,
      ],
      r,
      r.recorded_at,
    );
  for (const r of db
    .prepare(
      "SELECT * FROM v_agents_failure_signatures WHERE distinct_sessions>=2 AND classification NOT IN ('expected_or_noise','cancelled')",
    )
    .all() as Row[])
    add(
      "agent_failure_sig",
      r.recurrence_key,
      r.normalized_template,
      [r.normalized_template, r.tool_or_component, r.error_code, r.repo_key],
      r,
      r.last_seen_at,
    );
}
export function basicRun(
  key: string,
  kind: string,
  title: string,
  file: string,
  data: Row = {},
): Row {
  return {
    run_key: key,
    run_kind: kind,
    source_run_id: null,
    title: safeText(title, 320).text,
    goal: null,
    status: "unknown",
    has_final_report: 0,
    open_questions_count: 0,
    answered_questions_count: 0,
    review_file_count: 0,
    started_at: null,
    ended_at: null,
    date_basis: "unknown",
    project_id: null,
    workflow_run_id: null,
    workspace_path: null,
    pr_url: null,
    source_file: redact(file),
    ...data,
  };
}
