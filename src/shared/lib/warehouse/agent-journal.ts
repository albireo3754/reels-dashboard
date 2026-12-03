import fs, { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { agentEventSchema } from "./schema";
import { hash } from "./identity";
import { agentEventsJournalPath, sourcesPath, noLinks } from "./paths";
import { jsonl } from "./readers/files";
import { redact, safeText } from "./redact";
import { fail, hashable, type DB, type Row } from "./types";
import { insert, meta, setMeta } from "./sqlite";
import { basicRun, decisionRecord, runKey } from "./agent-records";
import { normalizeFailure, dateKst } from "./agent-normalize";
export type AgentEvent = {
  schema_version: 1;
  event_id: string;
  payload: Row;
  hash: string;
  received_at: string;
};
export function parseAgentEvent(
  input: unknown,
  validateRunLocation = true,
): Row {
  if (Buffer.byteLength(JSON.stringify(input) ?? "") > 2 * 1024 * 1024)
    fail("INPUT_TOO_LARGE", "Agent input exceeds 2 MiB.");
  const parsed = agentEventSchema.safeParse(input);
  if (!parsed.success)
    fail(
      "INVALID_AGENT_EVENT",
      "Agent event does not satisfy the input contract.",
    );
  if (validateRunLocation && parsed.data.run_dir !== undefined) {
    const directory = parsed.data.run_dir;
    if (
      !directory.trim() ||
      directory.includes("\0") ||
      /^[a-z][a-z0-9+.-]*:\/\//i.test(directory)
    )
      fail("USAGE", "run_dir must be a local directory path.");
    const resolved = path.resolve(directory);
    if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory())
      fail("USAGE", "run_dir must be a directory.");
    if (
      parsed.data.event_type !== "failure_note" &&
      fs.existsSync(path.join(resolved, "decisions.md"))
    )
      fail(
        "USAGE",
        "This run uses decisions.md; record the decision there instead of logging it twice.",
      );
  }
  if (
    validateRunLocation &&
    parsed.data.event_type !== "failure_note" &&
    parsed.data.run_key?.startsWith("herdr:")
  ) {
    const relative = parsed.data.run_key.slice("herdr:".length),
      home = os.homedir();
    const resolved = path.resolve(home, relative);
    if (
      !path.isAbsolute(relative) &&
      (resolved === home || resolved.startsWith(home + path.sep)) &&
      fs.existsSync(path.join(resolved, "decisions.md"))
    )
      fail(
        "USAGE",
        "This run uses decisions.md; record the decision there instead of logging it twice.",
      );
  }
  const clean = (v: any): any =>
    typeof v === "string"
      ? redact(v)
      : Array.isArray(v)
        ? v.map(clean)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]))
          : v;
  const p = clean(parsed.data);
  if (p.message != null) {
    p.message_redacted = p.message;
    delete p.message;
  }
  if (p.run_dir) {
    p.run_key ??= runKey(parsed.data.run_dir!);
    delete p.run_dir;
  }
  return p;
}
export function readAgentJournal(dbPath: string) {
  const file = agentEventsJournalPath(dbPath);
  if (!fs.existsSync(file))
    return {
      entries: [] as AgentEvent[],
      bytes: 0,
      hash: hash(""),
      pending: 0,
    };
  noLinks(file);
  const log = jsonl(file),
    seen = new Map<string, string>(),
    entries: AgentEvent[] = [];
  for (const raw of log.data) {
    const p = agentEventSchema.safeParse(raw.payload);
    if (
      !p.success ||
      raw.schema_version !== 1 ||
      typeof raw.received_at !== "string" ||
      !Number.isFinite(Date.parse(raw.received_at)) ||
      raw.event_id !== raw.payload.event_id ||
      hash(raw.payload) !== raw.hash
    )
      fail("JOURNAL_CORRUPT", "Agent journal checksum is invalid.", 11);
    if (seen.has(raw.event_id) && seen.get(raw.event_id) !== raw.hash)
      fail("EVENT_CONFLICT", "Agent journal event ID conflicts.", 5);
    if (!seen.has(raw.event_id)) entries.push(raw as AgentEvent);
    seen.set(raw.event_id, raw.hash);
  }
  return { entries, bytes: log.bytes, hash: log.hash, pending: log.pending };
}
export function verifyAgentJournalPrefix(db: DB, dbPath: string) {
  const journal = readAgentJournal(dbPath),
    bytes = Number(meta(db, "agent_events_applied_bytes") ?? 0),
    prefix = meta(db, "agent_events_prefix_hash");
  if (
    bytes &&
    prefix &&
    (journal.bytes < bytes ||
      hash(
        fs
          .readFileSync(agentEventsJournalPath(dbPath))
          .subarray(0, bytes)
          .toString("utf8"),
      ) !== prefix)
  )
    fail(
      "JOURNAL_CORRUPT",
      "Applied agent journal prefix changed or is missing.",
      11,
    );
  return journal;
}
/** Caller holds the shared warehouse writer lock. */
export function appendAgentEvent(dbPath: string, input: unknown) {
  const clean = parseAgentEvent(input),
    payload = { ...clean, event_id: clean.event_id ?? hash(clean) },
    digest = hash(payload),
    journal = readAgentJournal(dbPath);
  if (journal.pending)
    fail(
      "JOURNAL_CORRUPT",
      "Incomplete agent journal tail; preserve and inspect it before writing.",
      11,
    );
  const prior = journal.entries.find((e) => e.event_id === payload.event_id);
  if (prior) {
    if (prior.hash !== digest)
      fail("EVENT_CONFLICT", "Event ID already has a different payload.", 5);
    return { event: prior, duplicate: true };
  }
  const dir = sourcesPath(dbPath),
    file = agentEventsJournalPath(dbPath);
  noLinks(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  noLinks(file);
  const event: AgentEvent = {
    schema_version: 1,
    event_id: payload.event_id,
    payload,
    hash: digest,
    received_at: new Date().toISOString(),
  };
  const fd = fs.openSync(
    file,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_APPEND |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, hashable(event) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const d = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(d);
  } finally {
    fs.closeSync(d);
  }
  return { event, duplicate: false };
}
export function replayAgentJournal(db: DB, dbPath: string) {
  const journal = verifyAgentJournalPrefix(db, dbPath),
    warnings: string[] = [],
    file = redact(agentEventsJournalPath(dbPath));
  for (const e of journal.entries) {
    const p = parseAgentEvent(e.payload, false);
    if (
      p.run_key &&
      !db.prepare("SELECT 1 FROM dim_agent_runs WHERE run_key=?").get(p.run_key)
    )
      insert(
        db,
        "dim_agent_runs",
        basicRun(p.run_key, "manual", p.run_key, file),
      );
    if (p.event_type === "failure_note") {
      const n = normalizeFailure({
        message_redacted: p.message_redacted ?? "",
        tool_or_component: p.tool_or_component,
        error_code: p.error_code,
        exit_code: p.exit_code,
        failure_kind: p.failure_kind,
      });
      insert(
        db,
        "fact_agent_failure_notes",
        {
          note_id: `cli:${e.event_id}`,
          recurrence_key: p.message_redacted
            ? n.recurrence_key
            : p.recurrence_key,
          normalized_template: n.normalized_template,
          message_redacted: p.message_redacted ?? "",
          tool_or_component: n.tool_or_component,
          repo_key: p.repo_key ?? null,
          error_code: n.error_code,
          root_cause: p.root_cause ?? null,
          resolution: p.resolution ?? null,
          outcome: p.outcome ?? "investigating",
          run_key: p.run_key ?? null,
          project_id: p.project_id ?? null,
          recorded_at: e.received_at,
          recorded_date_kst: dateKst(e.received_at),
          recorded_by_provider: p.recorded_by_provider ?? "manual",
          source_session_id: p.source_session_id ?? null,
          source_file: file,
        },
        "INSERT OR REPLACE",
      );
    } else {
      const id = `cli:${e.event_id}`;
      if (p.issue)
        insert(
          db,
          "fact_agent_decisions",
          decisionRecord({
            decision_id: id,
            run_key: p.run_key ?? null,
            project_id: p.project_id ?? null,
            decision_num: p.decision_num ?? null,
            authority: p.authority ?? "unknown",
            status: p.status ?? "decided",
            issue: p.issue,
            choice: p.choice ?? null,
            alternatives: p.alternatives ?? null,
            rationale: p.rationale ?? null,
            rollback_plan: p.rollback_plan ?? null,
            opinions_json: JSON.stringify(p.opinions ?? []),
            evidence_refs_json: JSON.stringify(p.evidence_refs ?? []),
            decided_at: e.received_at,
            decided_date_kst: dateKst(e.received_at),
            date_basis: "journal_received",
            source_file: file,
            source_locator: e.event_id,
          }),
          "INSERT OR IGNORE",
        );
    }
  }
  // Resolve transitions after every decision exists, including targets appended
  // later. Multiple transitions retain journal order (last transition wins).
  for (const e of journal.entries) {
    const p = parseAgentEvent(e.payload, false);
    if (p.event_type !== "decision_supersede") continue;
    const reason =
      p.reverted_reason == null ? null : safeText(p.reverted_reason);
    const result = db
      .prepare(
        "UPDATE fact_agent_decisions SET status=?,was_reverted=?,superseded_by_decision_id=?,reverted_reason=?,truncated=MAX(truncated,?) WHERE decision_id=?",
      )
      .run(
        p.reverts ? "reverted" : "superseded",
        p.reverts ? 1 : 0,
        p.issue ? `cli:${e.event_id}` : null,
        reason?.text ?? null,
        reason?.truncated ? 1 : 0,
        p.supersedes,
      );
    if (!result.changes) warnings.push("decision_supersede_target_missing");
  }
  setMeta(db, "agent_events_applied_bytes", String(journal.bytes));
  setMeta(db, "agent_events_prefix_hash", journal.hash);
  if (journal.pending) warnings.push("pending_agent_journal_tail");
  return { ...journal, warnings };
}
