import { SessionObserver } from "./agent-session";
import type { KnownRun } from "../agent-records";
import { integer, iso, type UsageEvent, type Row } from "../types";
import { hash } from "../identity";
import { jsonl, walk } from "./files";
export function readCodex(root: string, known: KnownRun[] = []) {
  const events = new Map<string, UsageEvent>(),
    warnings: string[] = [];
  const agentSessions: Row[] = [],
    agentFailures: Row[] = [];
  const files = walk(
    root,
    (f) => f.endsWith(".jsonl") || f.endsWith(".jsonl.zst"),
  );
  const skipped = files.filter((f) => f.endsWith(".jsonl.zst")).length;
  if (skipped) warnings.push(`codex_zst_skipped:${skipped}`);
  for (const file of files.filter((f) => f.endsWith(".jsonl"))) {
    const log = jsonl(file);
    if (log.pending) warnings.push("pending_jsonl_tail");
    let session: Row = {},
      context: Row = {},
      previous = [0, 0, 0, 0],
      epoch = 0,
      latest: UsageEvent | undefined;
    const seen = new Set<string>(),
      tools = new Set<string>(),
      turns = new Set<string>();
    const observer = new SessionObserver("codex", file, known);
    for (const row of log.data) {
      observer.observe(row);
      const p = row.payload ?? {};
      if (row.type === "session_meta") {
        session = p;
        continue;
      }
      if (row.type === "turn_context") {
        context = p;
        continue;
      }
      if (
        row.type === "response_item" &&
        ["function_call", "custom_tool_call"].includes(p.type) &&
        p.call_id
      )
        tools.add(p.call_id);
      if (row.type === "event_msg" && p.type === "task_complete" && latest) {
        const turn = p.turn_id ?? context.turn_id;
        if (turn && !turns.has(turn)) {
          turns.add(turn);
          latest.turns = (latest.turns ?? 0) + 1;
        }
      }
      if (row.type !== "event_msg" || p.type !== "token_count") continue;
      const u = p.info?.total_token_usage;
      if (!u) {
        warnings.push("codex_usage_missing");
        continue;
      }
      const input = integer(u.input_tokens),
        read = integer(u.cached_input_tokens),
        write = integer(u.cache_write_input_tokens),
        output = integer(u.output_tokens),
        total = integer(u.total_tokens);
      if (
        input === null ||
        read === null ||
        write === null ||
        output === null ||
        total !== input + output ||
        read + write > input
      ) {
        warnings.push("codex_usage_unsupported");
        const id = hash([
          session.id ?? session.session_id,
          context.turn_id,
          row.timestamp,
          "unsupported",
        ]);
        events.set(id, {
          id,
          provider: "codex",
          session: session.id ?? session.session_id ?? hash(file),
          sourceType: "codex_session",
          file,
          timestamp:
            iso(row.timestamp ?? session.timestamp) ??
            new Date(0).toISOString(),
          model: context.model,
          cwd: context.cwd ?? session.cwd,
          tokens: [null, null, null, null],
          status: "partial",
        });
        continue;
      }
      const current = [input - read - write, write, read, output];
      const signature = hash([
        session.id ?? session.session_id,
        current,
        context.turn_id,
      ]);
      if (seen.has(signature)) continue;
      seen.add(signature);
      const reset = current.some((n, i) => n < previous[i]);
      if (reset) {
        warnings.push("codex_counter_reset");
        previous = [0, 0, 0, 0];
        epoch++;
      }
      const delta = current.map(
        (n, i) => n - previous[i],
      ) as UsageEvent["tokens"];
      previous = current;
      if (delta.every((n) => n === 0)) continue;
      const timestamp =
          iso(row.timestamp ?? session.timestamp) ?? new Date(0).toISOString(),
        sid = session.id ?? session.session_id ?? hash(file);
      const id = hash([sid, epoch, current, context.turn_id]);
      latest = {
        id,
        provider: "codex",
        session: sid,
        sourceType: "codex_session",
        file,
        timestamp,
        model: context.model,
        cwd: context.cwd ?? session.cwd,
        projectId: context.projectId ?? session.projectId,
        role: context.agent_role,
        stage: context.stage,
        tokens: reset ? [null, null, null, null] : delta,
        status: reset
          ? "partial"
          : row.timestamp
            ? undefined
            : "date_estimated",
        tools: tools.size,
      };
      tools.clear();
      events.set(id, latest);
    }
    const observed = observer.finish();
    agentSessions.push(observed.session);
    agentFailures.push(...observed.failures);
  }
  return {
    events: [...events.values()],
    warnings,
    agentSessions,
    agentFailures,
  };
}
