import { SessionObserver } from "./agent-session";
import { basicRun, failureRecord, type KnownRun } from "../agent-records";
import { redact } from "../redact";
import path from "node:path";
import { integer, iso, type Row, type UsageEvent } from "../types";
import { hash } from "../identity";
import { json, jsonl, walk } from "./files";
export function readClaude(root: string, known: KnownRun[] = []) {
  const workflows = walk(root, (f) =>
    /[/\\]workflows[/\\]wf_[^/]+\.json$/.test(f),
  );
  const agents = new Map<string, Row>();
  const agentRuns: Row[] = [],
    agentSessions: Row[] = [],
    agentFailures: Row[] = [];
  for (const f of workflows) {
    const w = json(f),
      args = typeof w.args === "string" ? JSON.parse(w.args) : (w.args ?? {});
    const key = `claude-wf:${w.runId ?? path.basename(f, ".json")}`;
    agentRuns.push(
      basicRun(
        key,
        "claude_workflow",
        String(w.name ?? w.runId ?? "Workflow"),
        f,
        {
          source_run_id: w.runId ?? null,
          status:
            w.status === "completed"
              ? "completed"
              : ["failed", "killed"].includes(w.status)
                ? "failed"
                : "unknown",
          workspace_path:
            args.runDir || args.runsDir
              ? redact(args.runDir ?? args.runsDir)
              : null,
          started_at: iso(
            w.startedAt ?? w.startTime ?? w.createdAt ?? w.timestamp,
          ),
          ended_at: iso(w.completedAt ?? w.endedAt),
          date_basis:
            w.startedAt || w.startTime || w.createdAt || w.timestamp
              ? "explicit"
              : "unknown",
        },
      ),
    );
    if (["failed", "killed"].includes(w.status))
      agentFailures.push(
        failureRecord("claude", null, `wf:${w.runId}`, f, "status", {
          failure_kind: "workflow_failed",
          message: String(w.error ?? w.status),
          run_key: key,
          timestamp: w.completedAt ?? w.updatedAt,
        }),
      );
    for (const a of w.workflowProgress ?? [])
      if (a.state === "error")
        agentFailures.push(
          failureRecord(
            "claude",
            null,
            `wf:${w.runId}:${a.agentId}:${a.attempt ?? 1}`,
            f,
            `workflowProgress:${a.agentId}`,
            {
              failure_kind: "workflow_failed",
              message: String(a.error ?? a.message ?? "workflow agent error"),
              run_key: key,
              timestamp: a.updatedAt ?? w.updatedAt,
            },
          ),
        );
    for (const a of w.workflowProgress ?? [])
      if (a.type === "workflow_agent" && a.agentId)
        agents.set(`${w.runId}:${a.agentId}`, {
          projectId: args.projectId,
          cwd: args.runDir ?? args.runsDir,
          explicit: args.runDir ?? args.runsDir,
          run_key: key,
          role: a.label,
          stage: a.phaseTitle,
        });
  }
  const events = new Map<string, UsageEvent>(),
    warnings: string[] = [],
    messageTools = new Map<string, Set<string>>(),
    toolOwners = new Map<string, { message: string; name: string }>(),
    results = new Map<string, { bytes: number | null; error: boolean }>(),
    turnOwners = new Map<string, string>();
  for (const file of walk(root, (f) => f.endsWith(".jsonl"))) {
    const log = jsonl(file);
    if (log.pending) warnings.push("pending_jsonl_tail");
    const wfRun = file.match(/[/\\]workflows[/\\]([^/\\]+)[/\\]/)?.[1];
    const wfAgent = path.basename(file).match(/^agent-(.+)\.jsonl$/)?.[1];
    const observer = new SessionObserver(
      "claude",
      file,
      known,
      agents.get(`${wfRun}:${wfAgent}`),
    );
    for (const row of log.data) {
      observer.observe(row);
      if (row.type === "user")
        for (const result of Array.isArray(row.message?.content)
          ? row.message.content
          : []) {
          if (result.type !== "tool_result" || !result.tool_use_id) continue;
          const content = result.content ?? row.toolUseResult?.file?.content;
          const text =
            typeof content === "string"
              ? content
              : Array.isArray(content) &&
                  content.every(
                    (v: Row) => v.type === "text" && typeof v.text === "string",
                  )
                ? content.map((v: Row) => v.text).join("")
                : null;
          results.set(result.tool_use_id, {
            bytes: text === null ? null : Buffer.byteLength(text),
            error: result.is_error === true,
          });
        }
      if (row.type !== "assistant" || !row.message?.id) continue;
      const m = row.message,
        u = m.usage ?? {},
        agent =
          row.agentId ?? path.basename(file).match(/^agent-(.+)\.jsonl$/)?.[1];
      const run = file.match(/[/\\]workflows[/\\]([^/\\]+)[/\\]/)?.[1];
      const context = agents.get(`${run}:${agent}`) ?? {};
      const toolIds = messageTools.get(m.id) ?? new Set<string>();
      for (const c of m.content ?? [])
        if (c.type === "tool_use" && c.id && !toolIds.has(c.id)) {
          toolIds.add(c.id);
          toolOwners.set(c.id, { message: m.id, name: c.name });
        }
      const tokens: [
        number | null,
        number | null,
        number | null,
        number | null,
      ] = [
        integer(u.input_tokens),
        integer(u.cache_creation_input_tokens),
        integer(u.cache_read_input_tokens),
        integer(u.output_tokens),
      ];
      messageTools.set(m.id, toolIds);
      const old = events.get(m.id),
        timestamp = iso(row.timestamp);
      if (old && hash(old.tokens) !== hash(tokens))
        warnings.push("claude_stream_usage_updated");
      const event: UsageEvent = {
        id: m.id,
        provider: "claude",
        session: agent
          ? `${row.sessionId ?? "unknown"}:${agent}`
          : (row.sessionId ?? hash(file)),
        parent: row.parentSessionId ?? (agent ? row.sessionId : undefined),
        sourceType: agent ? "claude_subagent" : "claude_session",
        file,
        timestamp: timestamp ?? new Date(0).toISOString(),
        model: m.model,
        role: row.agentRole ?? context.role ?? old?.role,
        stage: row.stage ?? context.stage ?? old?.stage,
        cwd: context.cwd ?? old?.cwd ?? row.cwd,
        projectId: row.projectId ?? context.projectId ?? old?.projectId,
        runId: row.workflowRunId ?? old?.runId,
        tokens,
        status: timestamp ? undefined : "date_estimated",
        tools: toolIds.size,
      };
      if (m.stop_reason === "end_turn") turnOwners.set(m.id, m.id);
      // Message IDs are provider-global: copied parent/subagent streams count once.
      if (
        !old ||
        tokens.every((t) => t !== null) ||
        !old.tokens.every((t) => t !== null)
      )
        events.set(m.id, event);
    }
    const observed = observer.finish();
    agentSessions.push(observed.session);
    agentFailures.push(...observed.failures);
  }
  for (const message of turnOwners.values()) {
    const e = events.get(message);
    if (e) e.turns = (e.turns ?? 0) + 1;
  }
  for (const [id, result] of results) {
    const owner = toolOwners.get(id),
      event = owner ? events.get(owner.message) : undefined;
    if (!event) continue;
    if (owner?.name === "Read" && result.bytes !== null)
      event.readBytes = (event.readBytes ?? 0) + result.bytes;
    if (result.error) event.errors = (event.errors ?? 0) + 1;
  }
  return {
    events: [...events.values()],
    warnings,
    agentRuns,
    agentSessions,
    agentFailures,
  };
}
