import path from "node:path";
import {
  agentSession,
  failureRecord,
  actualPrompt,
  type KnownRun,
} from "../agent-records";
import { textContent } from "../agent-normalize";
import { hash } from "../identity";
import { iso, type Row } from "../types";
/** A per-file observer fed by the existing usage loop. Never reads the file again. */
export class SessionObserver {
  private data: Row = {};
  private sid: string;
  private prompt: string | undefined;
  private calls = new Map<string, Row>();
  private failures = new Map<string, Row>();
  private completed = new Set<string>();
  private line = 0;
  constructor(
    private provider: "claude" | "codex",
    private file: string,
    private known: KnownRun[],
    private workflow: Row = {},
  ) {
    this.sid = hash(file);
  }
  observe(row: Row) {
    this.line++;
    const time = iso(row.timestamp);
    if (time) {
      if (!this.data.started_at || time < this.data.started_at)
        this.data.started_at = time;
      if (!this.data.ended_at || time > this.data.ended_at)
        this.data.ended_at = time;
    }
    if (this.provider === "claude") this.claude(row);
    else this.codex(row);
  }
  private first(text: string) {
    if (!this.prompt && actualPrompt(text)) this.prompt = text;
  }
  private failure(id: string, row: Row) {
    // Retain only the redacted normalized observation, never a command or full output.
    if (!this.failures.has(id))
      this.failures.set(
        id,
        failureRecord(this.provider, null, id, this.file, `L${this.line}`, row),
      );
  }
  private claude(row: Row) {
    const agent =
      row.agentId ?? path.basename(this.file).match(/^agent-(.+)\.jsonl$/)?.[1];
    if (row.sessionId)
      this.sid = agent ? `${row.sessionId}:${agent}` : row.sessionId;
    this.data = {
      ...this.data,
      cwd: this.workflow.cwd ?? row.cwd ?? this.data.cwd,
      parent: row.parentSessionId ?? (agent ? row.sessionId : null),
      kind: this.workflow.run_key
        ? "workflow_agent"
        : agent
          ? "subagent"
          : "main",
      model: row.message?.model ?? this.data.model,
      role: row.agentRole ?? this.workflow.role ?? this.data.role,
      branch: row.gitBranch ?? this.data.branch,
      explicit: this.workflow.explicit,
    };
    const content = row.message?.content;
    if (row.type === "user")
      this.first(
        textContent(
          Array.isArray(content)
            ? content.filter((c: Row) => c.type === "text")
            : content,
        ),
      );
    if (row.type === "assistant" && Array.isArray(content))
      for (const c of content)
        if (c.type === "tool_use")
          this.calls.set(c.id, {
            tool_or_component: c.name,
            command: c.name === "Bash" ? c.input?.command : undefined,
          });
    if (row.type === "user" && Array.isArray(content))
      for (const c of content)
        if (c.type === "tool_result" && c.is_error === true && c.tool_use_id) {
          const call = this.calls.get(c.tool_use_id) ?? {};
          this.failure(c.tool_use_id, {
            ...call,
            message: textContent(c.content),
            failure_kind: call.tool_or_component?.startsWith("mcp")
              ? "mcp_error"
              : "tool_error",
            timestamp: row.timestamp,
          });
        }
    if (row.isApiErrorMessage === true)
      this.failure(`api:${row.message?.id ?? row.uuid ?? this.line}`, {
        message: textContent(content),
        failure_kind: "api_error",
        error_code: String(
          row.apiErrorStatus ??
            row.apiErrorCode ??
            row.apiErrorType ??
            "api_error",
        ),
        timestamp: row.timestamp,
      });
  }
  private codex(row: Row) {
    const p = row.payload ?? {};
    if (row.type === "session_meta") {
      this.sid = p.id ?? p.session_id ?? this.sid;
      const guardian = p.source?.subagent?.other === "guardian";
      this.data = {
        ...this.data,
        cwd: p.cwd,
        parent:
          p.parent_thread_id ??
          p.source?.subagent?.thread_spawn?.parent_thread_id,
        kind: guardian ? "guardian" : p.source?.subagent ? "subagent" : "main",
        role: guardian ? "guardian" : p.agent_role,
        branch: p.git?.branch,
        repository_url: p.git?.repository_url,
      };
    }
    if (row.type === "turn_context")
      this.data = {
        ...this.data,
        cwd: p.cwd ?? this.data.cwd,
        model: p.model ?? this.data.model,
        role:
          this.data.kind === "guardian"
            ? "guardian"
            : (p.agent_role ?? this.data.role),
      };
    if (row.type === "event_msg" && p.type === "user_message")
      this.first(textContent(p.message));
    if (
      row.type === "response_item" &&
      p.type === "message" &&
      p.role === "user"
    )
      this.first(textContent(p.content));
    if (
      row.type === "response_item" &&
      ["function_call", "custom_tool_call"].includes(p.type) &&
      p.call_id
    ) {
      let args: Row = {};
      try {
        args =
          typeof p.arguments === "string"
            ? JSON.parse(p.arguments)
            : (p.arguments ?? {});
      } catch {
        /* not JSON arguments */
      }
      this.calls.set(p.call_id, {
        tool_or_component: p.name,
        command: args.cmd ?? args.command,
      });
    }
    if (row.type === "event_msg" && p.type === "turn_aborted")
      this.failure(`abort:${p.turn_id ?? row.timestamp}`, {
        failure_kind: "turn_aborted",
        message: p.reason ?? "turn aborted",
        timestamp: row.timestamp,
      });
    if (row.type === "event_msg" && p.type === "item_completed") {
      const item = p.item ?? {},
        type = String(item.type ?? item.kind ?? "")
          .replaceAll("_", "")
          .toLowerCase();
      if (type === "usermessage") this.first(textContent(item.content));
      const id = String(item.call_id ?? p.call_id ?? item.id ?? hash(item));
      this.completed.add(id);
      if (item.id) this.completed.add(String(item.id));
      this.failures.delete(`call:${id}`);
      const failed =
        item.status === "failed" ||
        item.success === false ||
        (type === "commandexecution" &&
          item.exit_code != null &&
          item.exit_code !== 0);
      if (
        !failed ||
        ![
          "commandexecution",
          "mcptoolcall",
          "dynamictoolcall",
          "filechange",
        ].includes(type)
      )
        return;
      const call = this.calls.get(id) ?? {};
      this.failure(`item:${item.id ?? id}`, {
        ...call,
        failure_kind:
          type === "commandexecution"
            ? "command_failed"
            : type === "mcptoolcall"
              ? "mcp_error"
              : "tool_error",
        tool_or_component:
          type === "mcptoolcall"
            ? `mcp:${item.server}:${item.tool}`
            : type === "filechange"
              ? "apply_patch"
              : (item.tool ?? call.tool_or_component),
        command: item.command ?? call.command,
        exit_code: item.exit_code,
        message: textContent(
          item.aggregated_output ??
            item.output ??
            item.content_items ??
            item.error ??
            item.result ??
            item,
        ),
        timestamp: row.timestamp,
      });
    }
    if (
      row.type === "response_item" &&
      ["custom_tool_call_output", "function_call_output"].includes(p.type) &&
      p.call_id &&
      !this.completed.has(p.call_id)
    ) {
      const failures = explicitFailures(p.output);
      if (failures.length) {
        const call = this.calls.get(p.call_id) ?? {},
          first = failures[0];
        this.failure(`call:${p.call_id}`, {
          ...call,
          ...first,
          timestamp: row.timestamp,
        });
      }
    }
  }
  finish() {
    const session = agentSession(
      this.provider,
      this.sid,
      this.file,
      this.data,
      this.known,
      this.prompt,
    );
    if (!session.run_key && this.workflow.run_key) {
      session.run_key = this.workflow.run_key;
      session.attribution_method = "explicit_id";
    }
    const failures = [...this.failures.values()].map((f) => ({
      ...f,
      failure_id: hash([this.provider, this.sid, f.source_event_id]),
      agent_session_id: session.agent_session_id,
      run_key: session.run_key,
      repo_key: session.repo_key,
    }));
    this.prompt = undefined;
    this.calls.clear();
    return { session, failures };
  }
}
/** Decode content-array and double-encoded JSON envelopes; only explicit failure signals count. */
export function explicitFailures(value: unknown, depth = 0): Row[] {
  if (depth > 8 || value == null) return [];
  if (Array.isArray(value))
    return value.flatMap((v) => explicitFailures(v, depth + 1));
  if (typeof value === "string") {
    try {
      return explicitFailures(JSON.parse(value), depth + 1);
    } catch {
      /* human-readable result */
    }
    if (
      /(?:auto[- ]?review|approval).{0,120}(?:reject|denied|거절)|rejected by.*(?:review|approval)/is.test(
        value,
      )
    )
      return [{ failure_kind: "approval_denied", message: value }];
    const code = value.match(
      /(?:Process exited with code|exit_code["']?\s*[:=])\s*(-?\d+)/i,
    );
    if (code && Number(code[1]) !== 0)
      return [
        {
          failure_kind: "command_failed",
          exit_code: Number(code[1]),
          message: value,
        },
      ];
    // Tool text often embeds one JSON exec result after a short prefix.
    const start = value.indexOf("{"),
      end = value.lastIndexOf("}");
    if (start >= 0 && end > start && (start > 0 || end < value.length - 1))
      try {
        return explicitFailures(
          JSON.parse(value.slice(start, end + 1)),
          depth + 1,
        );
      } catch {
        /* not a JSON envelope */
      }
    return [];
  }
  if (typeof value !== "object") return [];
  const v = value as Row;
  if (
    (typeof v.exit_code === "number" && v.exit_code !== 0) ||
    v.isError === true ||
    v.success === false ||
    v.status === "failed" ||
    v.error
  )
    return [
      {
        failure_kind: v.exit_code != null ? "command_failed" : "tool_error",
        exit_code: v.exit_code,
        message: textContent(
          v.output ?? v.error ?? v.content ?? v.message ?? v,
        ),
      },
    ];
  return [v.text, v.content, v.output, v.result].flatMap((x) =>
    explicitFailures(x, depth + 1),
  );
}
