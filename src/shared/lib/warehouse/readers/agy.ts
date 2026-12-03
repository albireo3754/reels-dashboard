import fs from "node:fs";
import path from "node:path";
import {
  agentSession,
  failureRecord,
  actualPrompt,
  type KnownRun,
} from "../agent-records";
import { textContent } from "../agent-normalize";
import { jsonl } from "./files";
import { iso, type Row } from "../types";
export function readAgy(root: string, known: KnownRun[] = []) {
  const agentSessions: Row[] = [],
    agentFailures: Row[] = [],
    warnings: string[] = [],
    workspaces = new Map<string, string>();
  const history = path.join(root, "history.jsonl");
  if (fs.existsSync(history))
    for (const r of jsonl(history).data)
      if (
        actualPrompt(textContent(r.display ?? r.text ?? r.message)) &&
        r.workspace
      )
        workspaces.set(r.conversationId ?? r.conversation_id, r.workspace);
  const brain = path.join(root, "brain");
  if (fs.existsSync(brain))
    for (const entry of fs.readdirSync(brain, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(brain, entry.name, ".system_generated", "logs"),
        full = path.join(dir, "transcript_full.jsonl"),
        fallback = path.join(dir, "transcript.jsonl"),
        file = fs.existsSync(full) ? full : fallback;
      if (!fs.existsSync(file)) continue;
      const log = jsonl(file),
        data: Row = { cwd: workspaces.get(entry.name) },
        failures = new Map<string, Row>();
      let prompt: string | undefined,
        line = 0;
      if (log.pending) warnings.push("pending_jsonl_tail");
      for (const r of log.data) {
        line++;
        const at = iso(r.created_at);
        if (at) {
          if (!data.started_at || at < data.started_at) data.started_at = at;
          if (!data.ended_at || at > data.ended_at) data.ended_at = at;
        }
        if (r.type === "PLANNER_RESPONSE") data.model = r.model ?? data.model;
        if (r.type === "USER_INPUT" && !prompt && actualPrompt(textContent(r)))
          prompt = textContent(r);
        if (r.type === "ERROR_MESSAGE" || r.status === "ERROR") {
          const id = `step:${r.step_index ?? line}`;
          if (!failures.has(id))
            failures.set(
              id,
              failureRecord("agy", entry.name, id, file, `L${line}`, {
                failure_kind: "tool_error",
                message: textContent(
                  textContent(r.message) ||
                    textContent(r.error) ||
                    textContent(r.content) ||
                    textContent(r.text),
                ),
                timestamp: r.created_at,
              }),
            );
        }
      }
      const session = agentSession(
        "agy",
        entry.name,
        file,
        data,
        known,
        prompt,
      );
      agentSessions.push(session);
      agentFailures.push(
        ...[...failures.values()].map((f) => ({
          ...f,
          run_key: session.run_key,
          repo_key: session.repo_key,
        })),
      );
    }
  const crashes = path.join(root, "crashes");
  let empty = 0;
  if (fs.existsSync(crashes))
    for (const e of fs.readdirSync(crashes, { withFileTypes: true }))
      if (e.isFile() && e.name.endsWith(".log")) {
        const file = path.join(crashes, e.name),
          stat = fs.statSync(file);
        if (stat.size === 0) {
          empty++;
          continue;
        }
        const fd = fs.openSync(file, "r"),
          bytes = Buffer.alloc(Math.min(stat.size, 64 * 1024));
        try {
          fs.readSync(fd, bytes, 0, bytes.length, 0);
        } finally {
          fs.closeSync(fd);
        }
        agentFailures.push(
          failureRecord("agy", null, `crash:${e.name}`, file, "L1", {
            failure_kind: "process_crash",
            message: bytes.toString("utf8"),
            timestamp: stat.mtime.toISOString(),
          }),
        );
      }
  if (empty) warnings.push(`agy_empty_crash_files:${empty}`);
  return { agentSessions, agentFailures, warnings };
}
