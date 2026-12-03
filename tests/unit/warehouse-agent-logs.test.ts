import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Readable } from "node:stream";
import { fixture, writeLines } from "./warehouse-fixtures";
import {
  redact,
  truncateCodePoints,
} from "../../src/shared/lib/warehouse/redact";
import {
  commandTool,
  normalizeFailure,
  repoKey,
} from "../../src/shared/lib/warehouse/agent-normalize";
import {
  attribution,
  agentSession,
  failureRecord,
  persistAgentResults,
  indexAgentDocuments,
} from "../../src/shared/lib/warehouse/agent-records";
import {
  parseDecisions,
  parseQuestions,
  readAgentRuns,
  tableCells,
} from "../../src/shared/lib/warehouse/readers/agent-runs";
import { readClaude } from "../../src/shared/lib/warehouse/readers/claude";
import { readCodex } from "../../src/shared/lib/warehouse/readers/codex";
import { readAgy } from "../../src/shared/lib/warehouse/readers/agy";
import { readAgentJournal } from "../../src/shared/lib/warehouse/agent-journal";
import {
  syncWarehouse,
  readOnly,
  rows,
  logDecision,
  logFailure,
  lookupFailure,
  searchWarehouse,
  sqlite,
  catalog,
  agentEventsJournalPath,
  validateDatabase,
  hash,
} from "../../src/shared/lib/warehouse";
import { run } from "../../src/app/cli/run";
const at = "2026-12-03T16:00:00Z";

test("redaction precedes Unicode truncation and guards automatic tokens without destroying identifiers", () => {
  const secret = "sk-" + "x".repeat(40),
    phone = ["010", "1234", "5678"].join("-"),
    home = ["/Users", "synthetic-person", "repo"].join("/");
  const text = redact(
    `Bearer ${"a".repeat(30)} ${secret} api_key=${"s".repeat(20)} https://demo:pass@example.com/path?token=abcdefg&ok=1 demo@example.com ${phone} ${home}`,
  );
  assert.ok(!text.includes(secret));
  assert.ok(!text.includes(phone));
  assert.ok(!text.includes("synthetic-person"));
  assert.match(text, /~\/repo/);
  assert.match(text, /REDACTED_EMAIL/);
  assert.match(text, /REDACTED_SECRET/);
  assert.equal(
    redact(
      "git@example.com:demo/repo.git noreply@example.com demo@users.noreply.github.com",
    ),
    "git@example.com:demo/repo.git noreply@example.com demo@users.noreply.github.com",
  );
  const digits = ["010", "1234", "5678"].join("") + " 403 4319";
  assert.equal(redact(digits), digits);
  assert.equal(
    redact("long_descriptive_identifier_without_digits", true),
    "long_descriptive_identifier_without_digits",
  );
  assert.equal(redact("aB1".repeat(12), true), "[REDACTED_TOKEN]");
  assert.equal(redact("a".repeat(32), true), "[REDACTED_TOKEN]");
  assert.deepEqual(truncateCodePoints("a😀나", 2), {
    text: "a😀",
    truncated: true,
  });
  for (const token of [
    "ghp_" + "a".repeat(25),
    "github_pat_" + "a".repeat(25),
    "AIza" + "a".repeat(24),
    "AKIA" + "A".repeat(16),
    "npm_" + "a".repeat(24),
    "xoxb-" + "a".repeat(16),
  ])
    assert.equal(redact(token), "[REDACTED_SECRET]");
  const pem =
    "-----BEGIN " +
    "PRIVATE KEY-----\nsynthetic\n-----END " +
    "PRIVATE KEY-----";
  assert.equal(redact(pem), "[REDACTED_PEM]");
});
test("failure normalization preserves diagnostic codes, distinguishes cancellation/noise/tests, unwraps commands", () => {
  assert.equal(
    commandTool('bash -lc "cd /tmp/demo && FOO=1 /opt/bin/node build.mjs"'),
    "node",
  );
  assert.equal(commandTool("env FOO=1 timeout 10 npx --yes tsc"), "tsc");
  assert.equal(
    commandTool(["/bin/zsh", "-lc", "npm run typecheck"]),
    "npm:typecheck",
  );
  assert.equal(commandTool("npm run typecheck"), "npm:typecheck");
  assert.equal(commandTool("git push"), "git:push");
  const n = normalizeFailure({
    message:
      "heading\nError TS2345 EPERM SQLITE_CANTOPEN 403 4319 99999 /worktrees/demo-a/file.ts:123:4 .tmp-demo-a 2026-12-03T16:00:00Z deadbeef",
    command: "node build",
    exit_code: 1,
  });
  assert.match(
    n.normalized_template,
    /TS2345 EPERM SQLITE_CANTOPEN 403 4319 <NUM>/,
  );
  assert.match(n.normalized_template, /<WT>/);
  assert.match(n.normalized_template, /<LINE>/);
  assert.match(n.normalized_template, /<TS>/);
  assert.match(n.normalized_template, /<HEX>/);
  assert.equal(
    normalizeFailure({ message: "nothing", command: "rg foo", exit_code: 1 })
      .classification,
    "expected_or_noise",
  );
  assert.equal(
    normalizeFailure({
      message: "no match",
      command: "git diff --exit-code",
      exit_code: 1,
    }).classification,
    "expected_or_noise",
  );
  assert.equal(
    normalizeFailure({
      message: "assert failed",
      command: "npm test",
      exit_code: 1,
    }).classification,
    "test_or_validation",
  );
  assert.equal(
    normalizeFailure({ message: "failure", exit_code: 1 }).classification,
    "unknown",
  );
  assert.equal(
    normalizeFailure({ message: "REPL 종료 Bash 미실행" }).classification,
    "cancelled",
  );
  assert.equal(
    normalizeFailure({
      message: "Auto-review rejected this action: permission denied EPERM",
    }).classification,
    "approval_denied",
  );
  assert.equal(
    normalizeFailure({ message: "cannot open core lock EPERM" }).classification,
    "operational",
  );
  assert.equal(
    normalizeFailure({ message: "oops", failure_kind: "turn_aborted" })
      .classification,
    "cancelled",
  );
});
test("Markdown headers, protected pipes, sections, questions, truncation and run-directory exclusions", () => {
  assert.deepEqual(tableCells("| 1 | a\\|b | `x|y` |"), ["1", "a|b", "`x|y`"]);
  const md = [
    "```md",
    "| # | 쟁점 | 선택 |",
    "|---|---|---|",
    "| 9 | hidden | hidden |",
    "```",
    "| # | 쟁점 | 선택 | Fable 의견 | Astra 의견 | 근거 파일 | 되돌리는 법 |",
    "|---|---|---|---|---|---|---|",
    "| 1 | parser | a\\|b `x|y` | yes | yes | [proof](https://example.com/proof?token=demo) | undo |",
    "## D1 details",
    "근거: section supplement",
    "## D2 second",
    "선택: keep",
    "근거: evidence.md",
  ].join("\n");
  const ds = parseDecisions(
    md,
    "manual:demo",
    "/private/demo/decisions.md",
    at,
  );
  assert.equal(ds.length, 2);
  assert.equal(ds[0].authority, "cross_review");
  assert.equal(ds[0].was_reverted, null);
  assert.match(ds[0].rationale, /supplement/);
  assert.equal(ds[1].choice, "keep");
  assert.ok(!ds[0].evidence_refs_json.includes("?token"));
  for (const header of ["쟁점", "결정", "지적", "요청"])
    for (const choice of ["선택", "반영", "판단", "방식"]) {
      const d = parseDecisions(
        `| 번호 | ${header} | ${choice} | Argon | Claude 의견 | 대조 근거 |\n|---|---|---|---|---|---|\n|2|issue|chosen|a|b|proof.md|`,
        "manual:x",
        "/private/demo/decisions.md",
      );
      assert.equal(d[0].choice, "chosen");
      assert.equal(d[0].authority, "cross_review");
    }
  const long = parseDecisions(
    `| # | 쟁점 | 선택 |\n|---|---|---|\n|1|issue|${"😀".repeat(2100)}|`,
    "manual:x",
    "/private/demo/decisions.md",
  )[0];
  assert.equal([...long.choice].length, 2000);
  assert.equal(long.truncated, 1);
  assert.equal(
    parseDecisions(
      "| # | 쟁점 |\n| no | separator |\n| 1 | wrong |",
      "manual:x",
      "/private/demo/decisions.md",
    ).length,
    0,
  );
  const qs = parseQuestions(
    "## Q1 choose\n기본값: option A\n## Q2 wait\n## 답 Q1 option B\nconfirmed",
    "manual:x",
    "/private/demo/ask-user.md",
  );
  assert.equal(qs[0].status, "decided");
  assert.match(qs[0].choice, /option B/);
  assert.equal(qs[1].choice, null);
  const f = fixture();
  try {
    const dir = path.join(f.sources, "2026-12-04-demo");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "decisions.md"), md);
    fs.writeFileSync(path.join(dir, "STATUS.md"), "## 최종 보고\ndone");
    const excluded = path.join(f.sources, "archive", "copy");
    fs.mkdirSync(excluded, { recursive: true });
    fs.writeFileSync(path.join(excluded, "decisions.md"), md);
    fs.writeFileSync(path.join(excluded, "STATUS.md"), "done");
    const r = readAgentRuns([f.sources, f.sources]);
    assert.equal(r.agentRuns.length, 1);
    assert.equal(r.decisions.length, 2);
    assert.equal(r.agentRuns[0].has_final_report, 1);
    assert.equal(r.agentRuns[0].started_at, "2026-12-03T15:00:00.000Z");
  } finally {
    f.cleanup();
  }
});
test("repo and attribution use actual git/worktree metadata, exact path boundaries and ambiguity", () => {
  const f = fixture();
  try {
    const repo = path.join(f.sources, "demo-repo"),
      wt = path.join(f.sources, "worktrees", "demo-repo-feature");
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    fs.mkdirSync(wt, { recursive: true });
    fs.writeFileSync(
      path.join(wt, ".git"),
      `gitdir: ${repo}/.git/worktrees/feature\n`,
    );
    assert.equal(repoKey(wt), "demo-repo");
    assert.equal(repoKey(repo), "demo-repo");
    assert.equal(repoKey("/missing", "git@example.com:org/demo.git"), "demo");
    assert.equal(
      repoKey(path.join(f.sources, "worktrees", "demo-repo-gone")),
      "demo-repo",
    );
    const known = [
      { directory: "/private/research/one", run_key: "manual:one" },
      { directory: "/private/research/two", run_key: "manual:two" },
    ];
    assert.equal(
      attribution(undefined, "read /private/research/one/brief.md", known)
        .attribution_method,
      "first_prompt_run_path",
    );
    assert.equal(
      attribution(undefined, "read /private/research/one-extra", known)
        .attribution_method,
      "unmatched",
    );
    assert.equal(
      attribution(
        undefined,
        "read /private/research/one and /private/research/two",
        known,
      ).attribution_method,
      "ambiguous",
    );
  } finally {
    f.cleanup();
  }
});
test("Claude single pass retains token contract and deduplicates tool/API failures including workflow runDir", () => {
  const f = fixture();
  try {
    const root = path.join(f.sources, "claude"),
      file = path.join(root, "demo.jsonl");
    const known = [
      { directory: "/private/research/demo", run_key: "manual:run" },
    ];
    const usage = {
      input_tokens: 10,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 2,
    };
    const failure = {
      type: "user",
      sessionId: "claude-demo",
      timestamp: at,
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "call",
            is_error: true,
            content: "EPERM cannot open core lock",
          },
        ],
      },
    };
    writeLines(file, [
      {
        type: "user",
        sessionId: "claude-demo",
        timestamp: at,
        message: { content: "Read /private/research/demo/BRIEF.md" },
      },
      {
        type: "assistant",
        sessionId: "claude-demo",
        timestamp: at,
        message: {
          id: "message",
          model: "demo-model",
          usage,
          content: [
            {
              type: "tool_use",
              id: "call",
              name: "Bash",
              input: { command: "hc send demo" },
            },
          ],
        },
      },
      failure,
      failure,
      {
        type: "assistant",
        sessionId: "claude-demo",
        timestamp: at,
        isApiErrorMessage: true,
        apiErrorStatus: 429,
        message: { id: "api-demo", content: "rate error" },
      },
    ]);
    const r = readClaude(root, known);
    assert.equal(r.agentSessions.length, 1);
    assert.equal(r.agentFailures.length, 2);
    assert.equal(
      r.agentSessions[0].attribution_method,
      "first_prompt_run_path",
    );
    assert.equal(r.events.find((e) => e.id === "message")?.tokens[0], 10);
    assert.equal(r.agentFailures[0].tool_or_component, "hc");
    const wf = path.join(root, "workflows", "wf_demo.json");
    fs.mkdirSync(path.dirname(wf), { recursive: true });
    fs.writeFileSync(
      wf,
      JSON.stringify({
        runId: "demo",
        args: { runDir: "/private/research/demo" },
        status: "failed",
        workflowProgress: [
          { type: "workflow_agent", agentId: "a", state: "error" },
        ],
      }),
    );
    const workflows = readClaude(root, known);
    assert.equal(
      workflows.agentRuns[0].workspace_path,
      "/private/research/demo",
    );
    assert.equal(
      workflows.agentFailures.filter(
        (x) => x.failure_kind === "workflow_failed",
      ).length,
      2,
    );
  } finally {
    f.cleanup();
  }
});
test("Codex item/call dedup, nested output JSON, guardian, abort and zst coverage", () => {
  const f = fixture();
  try {
    const root = path.join(f.sources, "sessions");
    const meta = {
      type: "session_meta",
      payload: {
        id: "codex-demo",
        cwd: "/private/demo",
        source: { subagent: { other: "guardian" } },
      },
      timestamp: at,
    };
    writeLines(path.join(root, "demo.jsonl"), [
      meta,
      {
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          call_id: "c1",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: "rg foo" }),
        },
      },
      {
        type: "response_item",
        timestamp: at,
        payload: {
          type: "custom_tool_call_output",
          call_id: "c1",
          output: JSON.stringify([
            {
              type: "input_text",
              text: JSON.stringify({ exit_code: 1, output: "empty" }),
            },
          ]),
        },
      },
      {
        type: "event_msg",
        timestamp: at,
        payload: {
          type: "item_completed",
          item: {
            id: "item1",
            call_id: "c1",
            type: "CommandExecution",
            exit_code: 1,
            command: "rg foo",
            aggregated_output: "empty",
          },
        },
      },
      {
        type: "response_item",
        timestamp: at,
        payload: {
          type: "custom_tool_call_output",
          call_id: "deny",
          output: [
            { type: "input_text", text: "Auto-review rejected this action" },
          ],
        },
      },
      {
        type: "event_msg",
        timestamp: at,
        payload: { type: "turn_aborted", turn_id: "t" },
      },
    ]);
    fs.writeFileSync(path.join(root, "old.jsonl.zst"), "synthetic skipped");
    const r = readCodex(root);
    assert.equal(r.agentSessions[0].session_kind, "guardian");
    assert.equal(r.agentFailures.length, 3);
    assert.equal(r.agentFailures[0].classification, "expected_or_noise");
    assert.ok(
      r.agentFailures.some((x) => x.classification === "approval_denied"),
    );
    assert.ok(r.warnings.includes("codex_zst_skipped:1"));
  } finally {
    f.cleanup();
  }
});
test("agy canonical transcript dedup, notification filtering, created_at and nonempty crashes", () => {
  const f = fixture();
  try {
    const root = path.join(f.sources, "agy"),
      dir = path.join(
        root,
        "brain",
        "demo-conversation",
        ".system_generated",
        "logs",
      );
    const r = {
      type: "ERROR_MESSAGE",
      status: "ERROR",
      step_index: 4,
      created_at: at,
      message: "EPERM demo failure",
    };
    writeLines(path.join(dir, "transcript_full.jsonl"), [r, r]);
    writeLines(path.join(dir, "transcript.jsonl"), [
      r,
      { ...r, step_index: 5 },
    ]);
    writeLines(path.join(dir, "chunks", "ignored.jsonl"), [r]);
    writeLines(path.join(root, "history.jsonl"), [
      {
        conversationId: "demo-conversation",
        workspace: "/private/demo",
        display: "start",
      },
      {
        conversationId: "demo-conversation",
        workspace: "/private/wrong",
        display: '<hc from="worker">notification',
      },
    ]);
    fs.mkdirSync(path.join(root, "crashes"));
    fs.writeFileSync(path.join(root, "crashes", "empty.log"), "");
    fs.writeFileSync(
      path.join(root, "crashes", "crash.log"),
      "fatal demo crash",
    );
    const result = readAgy(root);
    assert.equal(result.agentFailures.length, 2);
    assert.equal(result.agentSessions[0].cwd_masked, "/private/demo");
    assert.equal(result.agentFailures[0].occurred_date_kst, "2026-12-04");
    assert.ok(result.warnings.includes("agy_empty_crash_files:1"));
  } finally {
    f.cleanup();
  }
});
test("v3 observations, guardian isolation, preaggregated notes, searchable knowledge and synthetic catalog", async () => {
  const f = fixture();
  try {
    const root = path.join(f.sources, "codex");
    for (const [id, guardian] of [
      ["one", false],
      ["two", false],
      ["guardian", true],
    ] as const)
      writeLines(path.join(root, id + ".jsonl"), [
        {
          type: "session_meta",
          timestamp: at,
          payload: {
            id,
            source: guardian ? { subagent: { other: "guardian" } } : undefined,
          },
        },
        {
          type: "event_msg",
          timestamp: at,
          payload: {
            type: "item_completed",
            item: {
              id: "failure",
              type: "CommandExecution",
              exit_code: 1,
              command: "hc send demo",
              aggregated_output: "EPERM cannot open core lock",
            },
          },
        },
      ]);
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, codexDir: root });
    await logFailure(f.dbPath, {
      event_id: "fix",
      message: "EPERM cannot open core lock",
      tool_or_component: "hc",
      exit_code: 1,
      outcome: "fixed",
      resolution: "Use the permitted socket",
      recorded_by_provider: "codex",
      source_session_id: "one",
    });
    await logFailure(f.dbPath, {
      event_id: "no-fix",
      message: "EPERM cannot open core lock",
      tool_or_component: "hc",
      exit_code: 1,
      outcome: "did_not_work",
      resolution: "Retrying did not help",
    });
    const db = readOnly(f.dbPath, true);
    try {
      const sig = rows(db, "v_agents_failure_signatures")[0];
      assert.equal(sig.occurrence_count, 2);
      assert.equal(sig.distinct_sessions, 2);
      assert.equal(sig.note_count, 2);
      assert.equal(sig.did_not_work_count, 1);
      assert.equal(sig.latest_outcome, "fixed");
      assert.equal(rows(db, "fact_agent_failures").length, 3);
      assert.equal(
        rows(db, "unstructured_docs").filter(
          (x) => x.entity_type === "agent_failure_sig",
        ).length,
        1,
      );
      const lookup = lookupFailure(db, "EPERM cannot open core lock", {
        tool: "hc",
      });
      assert.equal(lookup.exact_notes.length, 2);
      assert.equal(lookup.exact_notes[0].outcome, "fixed");
      assert.match(lookup.notice, /never treat/);
      const search = searchWarehouse(db, "permitted", {
        ownership: "agent",
        channel: "agent",
        entityType: "agent_failure_note",
        include: ["metadata"],
      });
      assert.equal(search.rowCount, 1);
      assert.equal(search.results[0].metadata?.recorded_by_provider, "codex");
      assert.equal(catalog(db).queries.length, 12);
      assert.ok(
        !JSON.stringify(catalog(db)).includes("Use the permitted socket"),
      );
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("durable agent journal redaction, idempotence, conflicts, supersede, failed publish and sync replay", async () => {
  const f = fixture();
  try {
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const secret = "sk-" + "x".repeat(40),
      input = {
        event_id: "decision-one",
        issue: "Demo decision",
        choice: `Use ${secret}`,
        run_key: "manual:demo",
      };
    const one = await logDecision(f.dbPath, input);
    assert.equal((await logDecision(f.dbPath, input)).duplicate, true);
    await assert.rejects(
      logDecision(f.dbPath, { ...input, choice: "different" }),
      (e) => (e as any).code === "EVENT_CONFLICT",
    );
    assert.ok(
      !fs
        .readFileSync(agentEventsJournalPath(f.dbPath), "utf8")
        .includes(secret),
    );
    assert.equal(
      fs.statSync(agentEventsJournalPath(f.dbPath)).mode & 0o777,
      0o600,
    );
    assert.equal(fs.statSync(f.dbPath + ".sources").mode & 0o777, 0o700);
    await logDecision(f.dbPath, {
      event_id: "decision-two",
      issue: "New choice",
      choice: "B",
      supersedes: one.decisionId,
      reverts: true,
      reverted_reason: "😀".repeat(2100),
    });
    const missing = await logDecision(f.dbPath, { supersedes: "cli:missing" });
    assert.ok(missing.warnings.includes("decision_supersede_target_missing"));
    await assert.rejects(
      logFailure(
        f.dbPath,
        {
          event_id: "pending",
          message: "EPERM synthetic failure",
          resolution: "Inspect permission",
          outcome: "workaround",
        },
        () => {
          throw Error("synthetic publish failure");
        },
      ),
      (e) =>
        (e as any).details?.durable === true &&
        !(e as any).details.warehouseApplied,
    );
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const db = readOnly(f.dbPath, true);
    try {
      const old = db
        .prepare("SELECT * FROM fact_agent_decisions WHERE decision_id=?")
        .get(one.decisionId!);
      assert.equal(old?.was_reverted, 1);
      assert.equal(old?.status, "reverted");
      assert.equal([...String(old?.reverted_reason)].length, 2000);
      assert.equal(old?.truncated, 1);
      assert.equal(rows(db, "fact_agent_failure_notes").length, 1);
      assert.equal(
        searchWarehouse(db, "New choice", { entityType: "agent_decision" })
          .rowCount,
        1,
      );
    } finally {
      db.close();
    }
    const journal = readAgentJournal(f.dbPath);
    assert.equal(journal.entries.length, 4);
    const before = fs.readFileSync(f.dbPath);
    fs.appendFileSync(agentEventsJournalPath(f.dbPath), '{"incomplete":');
    await assert.rejects(
      logFailure(f.dbPath, { message: "new error" }),
      (e) => (e as any).code === "JOURNAL_CORRUPT",
    );
    assert.deepEqual(fs.readFileSync(f.dbPath), before);
    fs.writeFileSync(agentEventsJournalPath(f.dbPath), "");
    assert.throws(
      () => syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile }),
      (e) => (e as any).code === "JOURNAL_CORRUPT",
    );
  } finally {
    f.cleanup();
  }
});
test("replay recomputes note keys from redacted messages and rejects symlinks and invalid inputs before append", async () => {
  const f = fixture();
  try {
    const note = await logFailure(f.dbPath, {
      message: "EPERM demo failure",
      recurrence_key: "a".repeat(64),
    });
    const db = readOnly(f.dbPath, true);
    try {
      assert.notEqual(
        rows(db, "fact_agent_failure_notes")[0].recurrence_key,
        "a".repeat(64),
      );
    } finally {
      db.close();
    }
    const bytes = fs.readFileSync(agentEventsJournalPath(f.dbPath));
    await assert.rejects(logDecision(f.dbPath, { issue: "", choice: "bad" }));
    assert.deepEqual(fs.readFileSync(agentEventsJournalPath(f.dbPath)), bytes);
    await assert.rejects(
      logFailure(f.dbPath, { message: "error", project_id: "unknown" }),
    );
    assert.deepEqual(fs.readFileSync(agentEventsJournalPath(f.dbPath)), bytes);
    const link = path.join(f.root, "linked.sqlite");
    fs.symlinkSync(f.dbPath, link);
    await assert.rejects(
      logFailure(link, { message: "error" }),
      (e) => (e as any).code === "UNSAFE_PATH",
    );
    assert.ok(note.durable);
  } finally {
    f.cleanup();
  }
});
test("only blocked Reels workflow snapshots are agent failures", () => {
  const f = fixture();
  try {
    const source = new (sqlite().DatabaseSync)(f.reels);
    source
      .prepare(
        "UPDATE workflow_runs SET status='blocked',blocked_reason='Demo blocked check'",
      )
      .run();
    source.close();
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const db = readOnly(f.dbPath, true);
    try {
      assert.equal(rows(db, "dim_agent_runs")[0].run_key, "reels-wf:demo-run");
      assert.equal(
        rows(db, "fact_agent_failures")[0].failure_kind,
        "workflow_blocked",
      );
    } finally {
      db.close();
    }
    for (const status of ["waiting", "ready", "cancelled"]) {
      const s = new (sqlite().DatabaseSync)(f.reels);
      s.prepare("UPDATE workflow_runs SET status=?").run(status);
      s.close();
      syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
      const d = readOnly(f.dbPath);
      try {
        assert.equal(rows(d, "fact_agent_failures").length, 0);
      } finally {
        d.close();
      }
    }
  } finally {
    f.cleanup();
  }
});
test("CLI repeated roots, JSON and flag writers, bounded lookup worker and replay", async () => {
  const f = fixture();
  try {
    const cli = async (args: string[], input = "") => {
      let output = "";
      const exit = await run(["warehouse", ...args], {
        stdin: () => Readable.from([input]),
        stdout: (s) => (output += s),
        stderr: () => {},
        env: {
          ...process.env,
          REELS_USER_DATA: f.profile,
          REELS_WAREHOUSE_PATH: f.dbPath,
        },
        cwd: () => f.root,
        script: path.resolve("src/app/cli/main.ts"),
      });
      return { exit, data: JSON.parse(output) };
    };
    const a = path.join(f.sources, "a"),
      b = path.join(f.sources, "b");
    fs.mkdirSync(a);
    fs.mkdirSync(b);
    assert.equal(
      (await cli(["sync", "--agent-runs-dir", a, "--agent-runs-dir", b])).exit,
      0,
    );
    const d = await cli([
      "log-decision",
      "--issue",
      "CLI demo",
      "--choice",
      "option A",
      "--event-id",
      "cli-demo",
    ]);
    assert.equal(d.exit, 0);
    assert.equal(
      (
        await cli(
          ["log-failure", "--stdin"],
          JSON.stringify({
            message: "EPERM CLI demo",
            tool_or_component: "node",
            resolution: "Inspect permissions",
            outcome: "fixed",
          }),
        )
      ).exit,
      0,
    );
    const lookup = await cli([
      "lookup-failure",
      "--message",
      "EPERM CLI demo",
      "--tool",
      "node",
    ]);
    assert.equal(lookup.exit, 0);
    assert.equal(lookup.data.data.exact_notes.length, 1);
    assert.equal(
      (
        await cli([
          "log-decision",
          "--issue",
          "Revised CLI demo",
          "--supersedes",
          d.data.data.decisionId,
          "--reverts",
        ])
      ).exit,
      0,
    );
    assert.equal((await cli(["sync"])).exit, 0);
    assert.equal(
      (
        await cli([
          "search",
          "Revised",
          "--ownership",
          "agent",
          "--entity-type",
          "agent_decision",
        ])
      ).data.data.rowCount,
      1,
    );
  } finally {
    f.cleanup();
  }
});

test("Codex current argv and dynamic content_items preserve errors and explicit first user attribution", () => {
  const f = fixture();
  try {
    const root = path.join(f.sources, "codex-current");
    writeLines(path.join(root, "demo.jsonl"), [
      { type: "session_meta", timestamp: at, payload: { id: "current-demo" } },
      {
        type: "event_msg",
        timestamp: at,
        payload: {
          type: "item_completed",
          item: {
            id: "u",
            type: "UserMessage",
            content: [
              { type: "input_text", text: "Read /private/demo-run/BRIEF.md" },
            ],
          },
        },
      },
      {
        type: "event_msg",
        timestamp: at,
        payload: {
          type: "item_completed",
          item: {
            id: "c",
            type: "CommandExecution",
            command: ["/bin/zsh", "-lc", "npm run typecheck"],
            exit_code: 2,
            aggregated_output: "Error TS2345 demo",
          },
        },
      },
      {
        type: "event_msg",
        timestamp: at,
        payload: {
          type: "item_completed",
          item: {
            id: "d",
            type: "DynamicToolCall",
            tool: "demo_tool",
            status: "failed",
            success: false,
            content_items: [{ type: "text", text: "EPERM dynamic demo" }],
          },
        },
      },
    ]);
    const r = readCodex(root, [
      { directory: "/private/demo-run", run_key: "manual:demo" },
    ]);
    assert.equal(
      r.agentSessions[0].attribution_method,
      "first_prompt_run_path",
    );
    assert.equal(r.agentFailures[0].tool_or_component, "npm:typecheck");
    assert.equal(r.agentFailures[0].classification, "test_or_validation");
    assert.equal(r.agentFailures[1].short_message, "EPERM dynamic demo");
    assert.equal(
      normalizeFailure({ message: "### Error\nEPERM specific cause" })
        .short_message,
      "EPERM specific cause",
    );
  } finally {
    f.cleanup();
  }
});

test("R1 account redaction handles encoded home paths and contextual owners without changing prose", () => {
  assert.equal(
    redact("~/.claude/projects/-Users-alice-x/y.jsonl"),
    "~/.claude/projects/-~-x/y.jsonl",
  );
  assert.equal(
    redact("/private/tmp/-home-alice-x/session.jsonl"),
    "/private/tmp/-~-x/session.jsonl",
  );
  assert.equal(
    redact("drwxr-xr-x 2 alice staff 64", false, "alice"),
    "drwxr-xr-x 2 <user> staff 64",
  );
  assert.equal(
    redact("owner:alice  wheel 64", false, "alice"),
    "owner:<user>  wheel 64",
  );
  assert.equal(
    redact("/private/tmp/alice/result", false, "alice"),
    "/private/tmp/<user>/result",
  );
  assert.equal(
    redact(
      "alice public alice-repo git@example.com:alice/repo.git",
      false,
      "alice",
    ),
    "alice public alice-repo git@example.com:alice/repo.git",
  );
  assert.equal(redact("drwx 2 al staff 64", false, "al"), "drwx 2 al staff 64");
  assert.equal(
    redact("drwx 2 a.b+ staff 64", false, "a.b+"),
    "drwx 2 <user> staff 64",
  );
});
test("R1 HTTP codes require protocol or provider context; byte and line counts never split signatures", () => {
  const plain = normalizeFailure({
    message: "ls: README*: no matches found ... 544 bytes",
    failure_kind: "tool_error",
  });
  assert.equal(plain.error_code, null);
  assert.equal(plain.classification, "unknown");
  const variants = [500, 501, 505, 525, 561].map((n) =>
    normalizeFailure({
      message: `(eval):12: ===== not found\n${n} bytes`,
      tool_or_component: "cat",
      failure_kind: "tool_error",
    }),
  );
  assert.equal(new Set(variants.map((n) => n.recurrence_key)).size, 1);
  assert.ok(variants.every((n) => n.error_code === null));
  for (const message of [
    "HTTP/1.1 403",
    "HTTP 2 429",
    'statusCode": 503',
    "status=502",
    "504 Gateway Timeout",
    "500 Internal Server Error",
  ]) {
    const n = normalizeFailure({ message });
    assert.equal(n.classification, "operational");
    assert.match(n.error_code!, /^(403|429|5\d\d)$/);
  }
  assert.equal(
    normalizeFailure({ message: "503", failure_kind: "api_error" }).error_code,
    "503",
  );
  assert.equal(
    normalizeFailure({ message: "429", failure_kind: "mcp_error" }).error_code,
    null,
  );
  for (const code of ["ENOSPC", "EEXIST", "EBUSY", "ETIMEDOUT"]) {
    const n = normalizeFailure({ message: code });
    assert.equal(n.error_code, code);
    assert.equal(n.classification, "operational");
  }
});
test("R1 decisions retain suffix IDs, one-blank continuations, collisions and section enrichment", () => {
  const text =
    "| # | 쟁점 | 선택 |\n|---|---|---|\n|0|zero|a|\n|0b|zero b|b|\n\n|D1|one|c|\n|D9|nine|d|\n|0c|zero c|e|\n|D1|duplicate one|f|\n\n\n|D88|not a continuation|x|\n## D12 section\n선택: twelve\n## D0b supplement\n근거: more evidence";
  const warnings: string[] = [];
  const d = parseDecisions(
    text,
    "manual:rows",
    "/private/demo/decisions.md",
    at,
    warnings,
  );
  assert.equal(d.length, 7);
  assert.equal(new Set(d.map((x) => x.decision_id)).size, 7);
  for (const num of ["0", "0b", "0c", "1", "9", "12"])
    assert.ok(d.some((x) => x.decision_id === `manual:rows#D${num}`));
  assert.match(
    d.find((x) => x.issue === "duplicate one")!.decision_id,
    /#row\d+$/,
  );
  assert.match(
    d.find((x) => x.decision_num === "0b")!.rationale,
    /more evidence/,
  );
  assert.deepEqual(warnings, ["decision_id_collision"]);
  assert.ok(!d.some((x) => x.decision_num === "88"));
  const f = fixture();
  try {
    const dir = path.join(f.sources, "2026-12-04-demo");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "decisions.md"), text);
    fs.writeFileSync(path.join(dir, "STATUS.md"), "in progress");
    const r = syncWarehouse({
      dbPath: f.dbPath,
      profileRoot: f.profile,
      agentRunsDirs: [f.sources],
    });
    assert.ok(r.warnings?.includes("decision_id_collision"));
    assert.equal(r.counts?.fact_agent_decisions, 7);
  } finally {
    f.cleanup();
  }
});
test("R1 supersede resolves future journal targets and clears the obsolete missing-target warning", async () => {
  const f = fixture();
  try {
    const first = await logDecision(f.dbPath, {
      event_id: "early",
      supersedes: "cli:future",
      reverts: true,
      issue: "replacement",
      choice: "new",
    });
    assert.ok(first.warnings.includes("decision_supersede_target_missing"));
    const target = await logDecision(f.dbPath, {
      event_id: "future",
      issue: "old decision",
      choice: "old",
    });
    assert.deepEqual(target.warnings, []);
    assert.ok(
      !target.warehouse.warnings?.includes("decision_supersede_target_missing"),
    );
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const db = readOnly(f.dbPath);
    try {
      const row = db
        .prepare(
          "SELECT * FROM fact_agent_decisions WHERE decision_id='cli:future'",
        )
        .get();
      assert.equal(row?.status, "reverted");
      assert.equal(row?.superseded_by_decision_id, "cli:early");
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("R1 default search excludes agent knowledge until an agent scope is requested", async () => {
  const f = fixture();
  try {
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    await logDecision(f.dbPath, {
      issue: "합성 여행 agent policy",
      choice: "demo",
    });
    const db = readOnly(f.dbPath);
    try {
      const plain = searchWarehouse(db, "여행");
      assert.ok(plain.results.length > 0);
      assert.ok(plain.results.every((r) => r.ownership !== "agent"));
      for (const options of [
        { ownership: "agent" },
        { channel: "agent" },
        { entityType: "agent_decision" },
      ]) {
        const r = searchWarehouse(db, "여행", options);
        assert.equal(r.rowCount, 1);
        assert.equal(r.results[0].ownership, "agent");
      }
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("R1 Codex scans only the configured root, including zst coverage and unchanged token events", () => {
  const f = fixture();
  try {
    const root = path.join(f.sources, "sessions"),
      archive = path.join(f.sources, "archived_sessions");
    const messages = (id: string, input: number) => [
      { type: "session_meta", timestamp: at, payload: { id } },
      {
        type: "event_msg",
        timestamp: at,
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: input,
              cached_input_tokens: 0,
              cache_write_input_tokens: 0,
              output_tokens: 2,
              total_tokens: input + 2,
            },
          },
        },
      },
    ];
    writeLines(path.join(root, "active.jsonl"), messages("active", 10));
    writeLines(path.join(archive, "archived.jsonl"), messages("archive", 100));
    fs.writeFileSync(path.join(root, "active.jsonl.zst"), "synthetic");
    fs.writeFileSync(path.join(archive, "archive.jsonl.zst"), "synthetic");
    const scoped = readCodex(root);
    assert.equal(scoped.events.length, 1);
    assert.equal(scoped.events[0].tokens[0], 10);
    assert.deepEqual(scoped.warnings, ["codex_zst_skipped:1"]);
    const explicitParent = readCodex(f.sources);
    assert.equal(explicitParent.events.length, 2);
    assert.deepEqual(explicitParent.warnings, ["codex_zst_skipped:2"]);
  } finally {
    f.cleanup();
  }
});
async function r1Cli(
  f: ReturnType<typeof fixture>,
  args: string[],
  input = "",
) {
  let output = "";
  const exit = await run(["warehouse", ...args], {
    stdin: () => Readable.from([input]),
    stdout: (s) => (output += s),
    stderr: () => {},
    env: {
      ...process.env,
      REELS_USER_DATA: f.profile,
      REELS_WAREHOUSE_PATH: f.dbPath,
    },
    cwd: () => f.root,
    script: path.resolve("src/app/cli/main.ts"),
  });
  return { exit, data: JSON.parse(output) };
}
test("R1 flag and JSON run_dir reject decisions.md before any durable append", async () => {
  const f = fixture();
  try {
    const dir = path.join(f.sources, "herdr");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "decisions.md"), "# Decisions");
    for (const result of [
      await r1Cli(f, [
        "log-decision",
        "--issue",
        "demo",
        "--run-dir",
        "sources/herdr",
      ]),
      await r1Cli(
        f,
        ["log-decision", "--stdin"],
        JSON.stringify({ issue: "demo", run_dir: "sources/herdr" }),
      ),
      await r1Cli(
        f,
        ["log-decision", "--stdin"],
        JSON.stringify({ issue: "demo", run_dir: 42 }),
      ),
    ]) {
      assert.equal(result.exit, 2);
      assert.equal(result.data.error.code, "USAGE");
    }
    assert.equal(fs.existsSync(agentEventsJournalPath(f.dbPath)), false);
    await assert.rejects(
      logDecision(f.dbPath, { issue: "demo", run_dir: dir }),
      (e) => (e as any).code === "USAGE",
    );
    const allowed = path.join(f.sources, "outside");
    fs.mkdirSync(allowed);
    assert.equal(
      (
        await r1Cli(
          f,
          ["log-decision", "--stdin"],
          JSON.stringify({
            issue: "outside decision",
            run_dir: "sources/outside",
          }),
        )
      ).exit,
      0,
    );
    const db = readOnly(f.dbPath);
    try {
      assert.equal(rows(db, "dim_agent_runs").length, 1);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("R1 lookup returns ambiguous templates, accepts kind/exit filters and finds minor repositories", async () => {
  const f = fixture();
  try {
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const writable = new (sqlite().DatabaseSync)(f.dbPath);
    writable.exec("BEGIN");
    for (const [id, kind, code, repo] of [
      ["a", "command_failed", 1, "demo-major"],
      ["b", "command_failed", 1, "demo-major"],
      ["c", "command_failed", 1, "demo-minor"],
      ["d", "command_failed", 2, "demo-major"],
      ["e", "command_failed", 2, "demo-major"],
      ["f", "tool_error", 1, "demo-major"],
      ["g", "tool_error", 1, "demo-major"],
    ] as const) {
      const session = agentSession("codex", id, "/private/demo/session.jsonl");
      session.repo_key = repo;
      const failure = failureRecord(
        "codex",
        id,
        id,
        "/private/demo/session.jsonl",
        "L2",
        {
          message: "EPERM demo lookup failure",
          failure_kind: kind,
          exit_code: code,
          tool_or_component: "node",
          repo_key: repo,
          timestamp: at,
        },
      );
      persistAgentResults(writable, {
        agentSessions: [session],
        agentFailures: [failure],
      });
    }
    indexAgentDocuments(writable);
    validateDatabase(writable);
    writable.exec("COMMIT");
    writable.close();
    let db = readOnly(f.dbPath);
    let key: string;
    try {
      const ambiguous = lookupFailure(db, "EPERM demo lookup failure", {
        tool: "node",
      });
      assert.equal(ambiguous.exact_template_matches.length, 3);
      const bounded = lookupFailure(db, "EPERM demo lookup failure", {
        limit: 1,
      });
      assert.equal(bounded.exact_template_matches.length, 1);
      assert.equal(bounded.exact_template_matches_truncated, true);
      const minor = lookupFailure(db, "EPERM demo lookup failure", {
        repo: "demo-minor",
        tool: "node",
      });
      assert.equal(minor.exact_signature?.repo_key, "demo-major");
      assert.equal(minor.exact_signature?.source_session_id, "c");
      key = String(minor.exact_signature?.recurrence_key);
      const similar = lookupFailure(db, "EPERM demo different lookup", {
        repo: "demo-minor",
      });
      assert.ok(
        similar.similar_matches.some(
          (x) => x.entity_type === "agent_failure_sig",
        ),
      );
      const query = rows(db, "agents_queries")
        .find((q) => q.query_id === "repo-pitfalls")!
        .sql_template.replaceAll(":repo_key", "'demo-minor'");
      assert.equal(db.prepare(query).all().length, 1);
      const exact = lookupFailure(db, "EPERM demo lookup failure", {
        kind: "command_failed",
        exitCode: 2,
      });
      assert.equal(exact.exact_signature?.exit_code, 2);
      assert.equal(exact.exact_template_matches.length, 0);
    } finally {
      db.close();
    }
    await logFailure(f.dbPath, {
      recurrence_key: key!,
      repo_key: "demo-note",
      resolution: "A recorded remedy",
      outcome: "fixed",
    });
    db = readOnly(f.dbPath);
    try {
      assert.ok(
        lookupFailure(db, "EPERM demo lookup failure", { repo: "demo-note" })
          .exact_signature,
      );
      const q = rows(db, "agents_queries")
        .find((q) => q.query_id === "repo-pitfalls")!
        .sql_template.replaceAll(":repo_key", "'demo-note'");
      assert.equal(db.prepare(q).all().length, 1);
    } finally {
      db.close();
    }
    const cli = await r1Cli(f, [
      "lookup-failure",
      "--message",
      "EPERM demo lookup failure",
      "--kind",
      "command_failed",
      "--exit-code",
      "2",
    ]);
    assert.equal(cli.exit, 0);
    assert.equal(cli.data.data.exact_signature.exit_code, 2);
    assert.equal(
      (
        await r1Cli(f, [
          "lookup-failure",
          "--message",
          "demo",
          "--kind",
          "invented",
        ])
      ).exit,
      2,
    );
    assert.equal(
      (
        await r1Cli(f, [
          "lookup-failure",
          "--message",
          "demo",
          "--exit-code",
          "2.5",
        ])
      ).exit,
      2,
    );
  } finally {
    f.cleanup();
  }
});

test("R1 legacy journal projections apply current redaction without rewriting durable bytes", () => {
  const f = fixture();
  try {
    const payload = {
      event_type: "failure_note",
      event_id: "legacy-demo",
      message_redacted: "EPERM ~/.claude/projects/-Users-alice-demo/run",
      root_cause: "Inspect -home-alice-demo/run",
      outcome: "investigating",
    };
    const event = {
      schema_version: 1,
      event_id: payload.event_id,
      payload,
      hash: hash(payload),
      received_at: at,
    };
    fs.mkdirSync(f.dbPath + ".sources", { mode: 0o700 });
    const file = agentEventsJournalPath(f.dbPath);
    fs.writeFileSync(file, JSON.stringify(event) + "\n", { mode: 0o600 });
    const before = fs.readFileSync(file);
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    assert.deepEqual(fs.readFileSync(file), before);
    const db = readOnly(f.dbPath);
    try {
      const note = rows(db, "fact_agent_failure_notes")[0];
      assert.ok(!note.message_redacted.includes("alice"));
      assert.ok(!note.root_cause.includes("alice"));
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});

test("R2 decision tokens retain comments, suffixes and non-D prefixes", () => {
  const d = parseDecisions(
    "| # | 쟁점 | 선택 |\n|---|---|---|\n|D1 (운영)|one|a|\n|M1 note|manual|b|\n|0b (review)|suffix|c|\n|Argon 권고|unnumbered|d|",
    "manual:r2",
    "/private/demo/decisions.md",
  );
  assert.deepEqual(
    d.map((r) => r.decision_id),
    ["manual:r2#D1", "manual:r2#M1", "manual:r2#D0b", "manual:r2#row1"],
  );
  assert.equal(d[1].decision_num, "M1");
  assert.equal(d[1].source_locator, "#M1");
});
test("R2 MCP numbers need HTTP context while API numbers remain supported", () => {
  assert.equal(
    normalizeFailure({
      message: "failure in /tmp/claude-501/task",
      failure_kind: "mcp_error",
    }).error_code,
    null,
  );
  assert.equal(
    normalizeFailure({ message: "statusCode: 503", failure_kind: "mcp_error" })
      .error_code,
    "503",
  );
  assert.equal(
    normalizeFailure({ message: "503", failure_kind: "api_error" }).error_code,
    "503",
  );
});
test("R2 redacts URL-encoded homes and exact reverse-DNS user segments", () => {
  assert.equal(
    redact("obsidian://open?path=%2FUsers%2Falice%2Fnotes"),
    "obsidian://open?path=~%2Fnotes",
  );
  assert.equal(redact("%2fhome%2falice%2fnotes"), "~%2fnotes");
  assert.equal(
    redact("com.alice.demo com.alice2.demo alice", false, "alice"),
    "com.<user>.demo com.alice2.demo alice",
  );
});
test("R2 home-relative Herdr keys reject new decisions without blocking notes or durable replay", async (t) => {
  const f = fixture();
  try {
    t.mock.method(os, "homedir", () => f.sources);
    const dir = path.join(f.sources, "guard");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "decisions.md"), "# Synthetic decisions");
    const response = await r1Cli(f, [
      "log-decision",
      "--issue",
      "duplicate",
      "--run-key",
      "herdr:guard",
    ]);
    assert.equal(response.data.error.code, "USAGE");
    assert.equal(fs.existsSync(agentEventsJournalPath(f.dbPath)), false);
    await assert.rejects(
      logDecision(f.dbPath, { issue: "duplicate", run_key: "herdr:guard" }),
      (e) => (e as any).code === "USAGE",
    );
    await logFailure(f.dbPath, {
      message: "EPERM demo",
      run_key: "herdr:guard",
    });
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    const db = readOnly(f.dbPath);
    try {
      assert.equal(rows(db, "fact_agent_failure_notes").length, 1);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});

test("merged search keeps agent exclusion, lightweight includes and identical empty-result scope", async () => {
  const f = fixture();
  try {
    const status = syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    assert.equal(status.schemaVersion, 3);
    assert.equal(status.coverage?.scope, "configured_sources_only");
    assert.ok(!status.coverage?.limits.includes("rebuild_recommended"));
    assert.ok(status.sourcePhaseMs);
    await logDecision(f.dbPath, {
      issue: "Shared demo policy",
      choice: "demo choice",
      project_id: "demo-project",
    });
    await logFailure(f.dbPath, {
      message: "EPERM shared demo failure",
      resolution: "demo fix",
      project_id: "demo-project",
    });
    const db = readOnly(f.dbPath, true);
    try {
      const light = searchWarehouse(db, "demo", { ownership: "agent" });
      assert.equal(light.rowCount, 2);
      assert.ok(
        light.results.every((r) => !("metadata" in r) && !("metrics" in r)),
      );
      assert.equal(
        light.results.find((r) => r.entity_type === "agent_decision")
          ?.entity_table,
        "fact_agent_decisions",
      );
      const flags = ["metadata", "metrics", "cost"] as const;
      for (let mask = 0; mask < 8; mask++) {
        const include = flags.filter((_, i) => mask & (1 << i));
        const result = searchWarehouse(db, "demo", {
          ownership: "agent",
          include,
        });
        assert.deepEqual(
          result.results.map((r) => [r.doc_id, r.rank]),
          light.results.map((r) => [r.doc_id, r.rank]),
        );
        for (const hit of result.results) {
          assert.equal("metadata" in hit, include.includes("metadata"));
          assert.equal("metrics" in hit, include.includes("metrics"));
          if (include.includes("metrics")) assert.deepEqual(hit.metrics, []);
        }
        if (include.includes("cost"))
          assert.deepEqual(Object.keys(result.projects!), ["demo-project"]);
      }
      for (const text of ["zzunmatched", "쀍"]) {
        assert.equal(
          searchWarehouse(db, text, { include: flags }).scopeDocCount,
          1,
        );
        assert.equal(
          searchWarehouse(db, text, { ownership: "agent" }).scopeDocCount,
          2,
        );
        assert.equal(
          searchWarehouse(db, text, { channel: "agent" }).scopeDocCount,
          2,
        );
        assert.equal(
          searchWarehouse(db, text, {
            entityType: "agent_decision",
            include: flags,
          }).scopeDocCount,
          1,
        );
        assert.equal(
          searchWarehouse(db, text, { channel: "naver-clip" }).scopeDocCount,
          0,
        );
      }
      assert.equal(searchWarehouse(db, "demo").scopeDocCount, 1);
    } finally {
      db.close();
    }
    const cli = await r1Cli(f, [
      "search",
      "demo",
      "--ownership",
      "agent",
      "--include",
      "metadata,metrics,cost",
    ]);
    assert.equal(cli.exit, 0);
    assert.equal(cli.data.data.rowCount, 2);
    assert.equal(
      cli.data.data.results.find((r: any) => r.entity_type === "agent_decision")
        .metadata.choice,
      "demo choice",
    );
    assert.deepEqual(Object.keys(cli.data.data.projects), ["demo-project"]);
    const empty = await r1Cli(f, [
      "search",
      "zzunmatched",
      "--include",
      "metadata",
    ]);
    assert.equal(empty.data.data.scopeDocCount, 1);
  } finally {
    f.cleanup();
  }
});
test("merged build diagnoses agent sources and validates every source directory", () => {
  const f = fixture();
  try {
    assert.throws(
      () =>
        syncWarehouse({
          dbPath: f.dbPath,
          profileRoot: f.profile,
          agentRunsDirs: [path.join(f.sources, "missing")],
        }),
      (e: any) =>
        e.details?.phase === "source:agentRunsDirs" &&
        e.details?.detail === "fs:ENOENT",
    );
    assert.throws(
      () =>
        syncWarehouse({
          dbPath: f.dbPath,
          profileRoot: f.profile,
          agentRunsDirs: [path.dirname(f.dbPath)],
        }),
      (e: any) =>
        e.code === "SOURCE_OUTPUT_COLLISION" && e.details?.phase === "init",
    );
  } finally {
    f.cleanup();
  }
});
