import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture, reference, writeLines } from "./warehouse-fixtures";
import {
  ingestReference,
  syncWarehouse,
  statusWarehouse,
  readOnly,
  rows,
} from "../../src/backend/warehouse";
import { readClaude } from "../../src/backend/warehouse/readers/claude";
import { readCodex } from "../../src/backend/warehouse/readers/codex";
import { readCredits } from "../../src/backend/warehouse/readers/credits";
import { parseReference } from "../../src/backend/warehouse/readers/references";
test("durable journal idempotence, partial update, conflict and replay after failed publish", async () => {
  const f = fixture();
  try {
    const first = await ingestReference(f.dbPath, reference());
    assert.equal(first.durable, true);
    const dbBeforeDuplicate = fs.readFileSync(f.dbPath);
    const size = fs.statSync(f.dbPath + ".sources/references.jsonl").size;
    assert.equal(
      (await ingestReference(f.dbPath, reference())).duplicate,
      true,
    );
    assert.equal(
      fs.statSync(f.dbPath + ".sources/references.jsonl").size,
      size,
    );
    const changed = reference({
      event_id: "next",
      reference: {
        channel: "reels",
        platform: "instagram",
        source_url: "https://www.instagram.com/reel/REF001/",
        collected_at: "2026-01-03T00:00:00Z",
        title: "새 제목",
      },
    });
    await assert.rejects(
      ingestReference(f.dbPath, changed, () => {
        throw new Error("rename failed");
      }),
      (e) => (e as any).details.durable && !(e as any).details.warehouseApplied,
    );
    assert.ok(statusWarehouse(f.dbPath).journalLagBytes! > 0);
    assert.notDeepEqual(fs.readFileSync(f.dbPath), dbBeforeDuplicate, "a duplicate still rebuilds the whole warehouse");
    await ingestReference(f.dbPath, changed);
    assert.equal(statusWarehouse(f.dbPath).journalLagBytes, 0);
    const db = readOnly(f.dbPath, true);
    try {
      const r = rows(db, "dim_references")[0];
      assert.equal(r.title, "새 제목");
      assert.equal(r.topic, "travel");
      assert.equal(rows(db, "fact_reference_metrics").length, 2);
    } finally {
      db.close();
    }
    await assert.rejects(
      ingestReference(f.dbPath, {
        ...changed,
        reference: { ...changed.reference, title: "conflict" },
      }),
      (e) => (e as any).code === "EVENT_CONFLICT",
    );
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile });
    assert.equal(statusWarehouse(f.dbPath).counts?.dim_references, 1);
    assert.equal(fs.statSync(f.dbPath + ".sources").mode & 0o777, 0o700);
    assert.equal(
      fs.statSync(f.dbPath + ".sources/references.jsonl").mode & 0o777,
      0o600,
    );
    for (const bad of [
      reference({ schema_version: 2 }),
      reference({ surprise: true }),
      reference({ metrics: [{ ...reference().metrics[0], value: null }] }),
      reference({
        reference: {
          ...reference().reference,
          source_url: "https://example.com/?signature=secret",
        },
      }),
    ])
      assert.throws(() => parseReference(bad));
  } finally {
    f.cleanup();
  }
});
test("Claude dedup/workflow attribution, Codex cumulative deltas/model day splits and credits", () => {
  const f = fixture();
  try {
    const claude = path.join(f.sources, "claude"),
      codex = path.join(f.sources, "codex");
    const c = {
      type: "assistant",
      sessionId: "demo-session",
      agentId: "demo-agent",
      cwd: f.sources,
      timestamp: "2026-01-01T14:59:00Z",
      message: {
        id: "message-a",
        model: "demo-model",
        usage: {
          input_tokens: 100,
          cache_creation_input_tokens: 20,
          cache_read_input_tokens: 50,
          output_tokens: 10,
        },
        content: [{ type: "tool_use", id: "tool-a", name: "Read" }],
      },
    };
    writeLines(
      path.join(claude, "subagents/workflows/wf_demo/agent-demo-agent.jsonl"),
      [
        c,
        c,
        {
          ...c,
          timestamp: "2026-01-01T15:01:00Z",
          message: { ...c.message, id: "message-b" },
        },
      ],
    );
    writeLines(path.join(claude, "copied.jsonl"), [c]);
    fs.mkdirSync(path.join(claude, "workflows"));
    fs.writeFileSync(
      path.join(claude, "workflows/wf_demo.json"),
      JSON.stringify({
        runId: "wf_demo",
        args: {
          projectId: "demo-project",
          runsDir: path.join(f.sources, "project"),
        },
        totalTokens: 99999999,
        workflowProgress: [
          {
            type: "workflow_agent",
            agentId: "demo-agent",
            label: "review",
            phaseTitle: "check",
            tokens: 99999999,
          },
        ],
      }),
    );
    const usage = (input: number, output: number) => ({
      input_tokens: input,
      cached_input_tokens: 20,
      cache_write_input_tokens: 10,
      output_tokens: output,
      reasoning_output_tokens: output,
      total_tokens: input + output,
    });
    const event = (u: unknown) => ({
      type: "event_msg",
      timestamp: "2026-01-02T00:00:00Z",
      payload: {
        type: "token_count",
        info: { total_token_usage: u, last_token_usage: usage(9999, 9999) },
      },
    });
    writeLines(path.join(codex, "demo.jsonl"), [
      {
        type: "session_meta",
        payload: { id: "codex-demo", cwd: path.join(f.sources, "project") },
      },
      {
        type: "turn_context",
        payload: {
          turn_id: "turn-a",
          model: "model-a",
          cwd: path.join(f.sources, "project"),
        },
      },
      event(usage(100, 10)),
      event(usage(100, 10)),
      {
        type: "turn_context",
        payload: {
          turn_id: "turn-b",
          model: "model-b",
          cwd: path.join(f.sources, "project"),
        },
      },
      event(usage(200, 30)),
    ]);
    const cc = readClaude(claude);
    assert.equal(cc.events.length, 2);
    assert.equal(
      cc.events.reduce((n, e) => n + (e.tokens[0] ?? 0), 0),
      200,
    );
    const cx = readCodex(codex);
    assert.deepEqual(
      cx.events.map((e) => e.tokens),
      [
        [70, 10, 20, 10],
        [100, 0, 0, 20],
      ],
    );
    const credits = path.join(f.sources, "credits.jsonl"),
      reserve = {
        type: "reserve",
        id: "credit-a",
        provider: "openai",
        microUsd: 1000000,
        at: 1767225600000,
      };
    writeLines(credits, [
      reserve,
      reserve,
      { ...reserve, type: "settle", microUsd: 500000 },
    ]);
    assert.equal(readCredits(credits).events[0].cost, 0.5);
    syncWarehouse({
      dbPath: f.dbPath,
      profileRoot: f.profile,
      claudeDir: claude,
      codexDir: codex,
      creditsFile: credits,
    });
    const db = readOnly(f.dbPath, true);
    try {
      const sessions = rows(db, "fact_ai_sessions");
      assert.equal(sessions.filter((r) => r.provider === "claude").length, 2);
      assert.equal(sessions.filter((r) => r.provider === "codex").length, 2);
      assert.equal(
        sessions
          .filter((r) => r.provider === "codex")
          .reduce((n, r) => n + r.total_tokens, 0),
        230,
      );
      assert.equal(
        sessions.find((r) => r.provider === "api")!.total_tokens,
        null,
      );
      assert.equal(
        sessions
          .filter((r) => r.provider === "claude")
          .reduce((n, r) => n + r.input_equiv_tokens, 0),
        360,
      );
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});
test("invalid oversized document never enters the durable journal; pending source tails stay pending", async () => {
  const f = fixture();
  try {
    const input = reference();
    input.reference.summary = "x".repeat(1024 * 1024);
    await assert.rejects(ingestReference(f.dbPath, input));
    assert.equal(fs.existsSync(f.dbPath + ".sources/references.jsonl"), false);
    const codex = path.join(f.sources, "codex");
    fs.mkdirSync(codex);
    const file = path.join(codex, "partial.jsonl");
    writeLines(file, [
      { type: "session_meta", payload: { id: "partial-demo" } },
      {
        type: "event_msg",
        timestamp: "2026-01-01T00:00:00Z",
        payload: {
          type: "token_count",
          info: { total_token_usage: { input_tokens: 10 } },
        },
      },
    ]);
    fs.appendFileSync(file, '{"unfinished":');
    const result = readCodex(codex);
    assert.ok(result.warnings.includes("pending_jsonl_tail"));
    assert.ok(result.warnings.includes("codex_usage_unsupported"));
    assert.deepEqual(result.events[0].tokens, [null, null, null, null]);
  } finally {
    f.cleanup();
  }
});
test("applied journal truncation blocks sync and ingest before any new durable write", async () => {
  const f = fixture();
  try {
    await ingestReference(f.dbPath, reference());
    const bytes = fs.readFileSync(f.dbPath);
    const journal = f.dbPath + ".sources/references.jsonl";
    fs.writeFileSync(journal, "");
    assert.throws(
      () => syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile }),
      (e) => (e as any).code === "JOURNAL_CORRUPT",
    );
    await assert.rejects(
      ingestReference(f.dbPath, reference({ event_id: "next" })),
      (e) => (e as any).code === "JOURNAL_CORRUPT",
    );
    assert.equal(fs.statSync(journal).size, 0);
    assert.deepEqual(fs.readFileSync(f.dbPath), bytes);
  } finally {
    f.cleanup();
  }
});

test("seed provenance survives JSONL sync, ingest and replay; removed project does not poison journal", async () => {
  const f = fixture();
  try {
    const seed = path.join(f.sources, "seed");
    const input = reference({
      reference: {
        ...reference().reference,
        source_file: "/private/data/research/reel.json",
        project_id: "demo-project",
      },
      metrics: [
        {
          ...reference().metrics[0],
          source_file: "/private/data/observations.json",
        },
      ],
    });
    const blog = reference({
      event_id: "blog-seed",
      reference: {
        channel: "blog",
        platform: "naver_blog",
        source_url: "https://blog.naver.com/demo_blog/987",
        collected_at: "2026-01-02T00:00:00Z",
        source_file: "/private/data/research/blog.json",
        title: "합성 블로그",
      },
      metrics: [],
    });
    writeLines(path.join(seed, "reels-references.jsonl"), [input]);
    writeLines(path.join(seed, "blog-references.jsonl"), [blog]);
    syncWarehouse({ dbPath: f.dbPath, profileRoot: f.profile, refsDir: seed });
    await ingestReference(f.dbPath, input);
    await ingestReference(f.dbPath, blog);
    let db = readOnly(f.dbPath, true);
    assert.equal(
      rows(db, "dim_references").find((r) => r.channel === "reels")!
        .source_file,
      "/private/data/research/reel.json",
    );
    assert.ok(
      rows(db, "fact_reference_metrics").every(
        (r) => r.source_file === "/private/data/observations.json",
      ),
    );
    db.close();
    const { sqlite } = await import("../../src/backend/warehouse/sqlite");
    const source = new (sqlite().DatabaseSync)(f.reels);
    source.exec(
      "PRAGMA foreign_keys=OFF; DELETE FROM outputs; DELETE FROM workflow_runs; DELETE FROM projects",
    );
    source.close();
    const journal = fs.readFileSync(f.dbPath + ".sources/references.jsonl");
    for (let retry = 0; retry < 2; retry++) {
      const status = syncWarehouse({
        dbPath: f.dbPath,
        profileRoot: f.profile,
        refsDir: null,
      });
      assert.ok(status.warnings.includes("reference_project_missing"));
      assert.equal(status.journalLagBytes, 0);
    }
    db = readOnly(f.dbPath, true);
    assert.equal(rows(db, "dim_references").length, 2);
    assert.ok(rows(db, "dim_references").every((r) => r.project_id === null));
    assert.equal(rows(db, "reference_project_links").length, 0);
    assert.ok(
      rows(db, "unstructured_docs").every((r) => r.project_id === null),
    );
    db.close();
    await assert.rejects(
      ingestReference(f.dbPath, { ...input, event_id: "new-missing-project" }),
      (e: any) => e.code === "PROJECT_MISSING",
    );
    assert.deepEqual(
      fs.readFileSync(f.dbPath + ".sources/references.jsonl"),
      journal,
    );
  } finally {
    f.cleanup();
  }
});

test("Claude real message format counts end_turn once across streaming copies and leaves absent context unknown", () => {
  const f = fixture();
  try {
    const root = path.join(f.sources, "claude");
    const message = {
      type: "assistant",
      sessionId: "demo-session",
      timestamp: "2026-01-02T00:00:00Z",
      cwd: f.sources,
      message: {
        id: "msg-1",
        model: "demo-model",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Done" }],
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 2,
        },
      },
    };
    writeLines(path.join(root, "session.jsonl"), [
      {
        type: "user",
        uuid: "prompt-1",
        isSidechain: false,
        message: { role: "user", content: "Question" },
      },
      {
        ...message,
        message: {
          ...message.message,
          id: "tool-msg",
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "read-1", name: "Read" }],
        },
      },
      {
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "read-1", content: "text" },
          ],
        },
      },
      { ...message, message: { ...message.message, stop_reason: null } },
      message,
      message,
      { ...message, message: { ...message.message, id: "msg-2" } },
    ]);
    writeLines(path.join(root, "copy.jsonl"), [message]);
    const events = readClaude(root).events;
    assert.equal(
      events.reduce((n, e) => n + (e.turns ?? 0), 0),
      2,
    );
    assert.equal(events.find((e) => e.id === "tool-msg")!.readBytes, 4);
    assert.ok(
      events.every(
        (e) =>
          e.role === undefined &&
          e.stage === undefined &&
          e.projectId === undefined,
      ),
    );
    syncWarehouse({
      dbPath: f.dbPath,
      profileRoot: f.profile,
      claudeDir: root,
    });
    const db = readOnly(f.dbPath, true);
    try {
      assert.equal(rows(db, "fact_ai_sessions")[0].turn_count, 2);
    } finally {
      db.close();
    }
  } finally {
    f.cleanup();
  }
});

test("10,000 usage attributions normalize source paths once and finish in two seconds", async (t) => {
  const { attribute } = await import("../../src/backend/warehouse/usage");
  const f = fixture();
  try {
    const resources = Array.from({ length: 1136 }, (_, i) => ({
      projectId: `p${i}`,
      path: path.join(f.sources, `p${i}`),
    }));
    for (const resource of resources) fs.mkdirSync(resource.path);
    const ctx = {
      projects: resources.map((r) => ({ id: r.projectId })),
      resources,
      references: [],
      runs: resources
        .slice(0, 31)
        .map((r, i) => ({
          id: `r${i}`,
          project_id: r.projectId,
          workspace: r.path,
        })),
    };
    let realpaths = 0;
    const original = fs.realpathSync;
    const spy = t.mock.method(fs, "realpathSync", (...args: any[]) => {
      realpaths++;
      return (original as any)(...args);
    });
    const started = performance.now();
    for (let i = 0; i < 10000; i++) {
      const n = i % resources.length;
      const e = {
        id: String(i),
        provider: "claude" as const,
        session: "s",
        sourceType: "claude_session",
        file: "demo.jsonl",
        timestamp: "2026-01-02T00:00:00Z",
        cwd: resources[n].path,
        tokens: [1, 0, 0, 1] as [number, number, number, number],
      };
      assert.equal(attribute(e, ctx).projectId, `p${n}`);
      assert.equal(
        attribute(e, ctx).method,
        n < 31 ? "workspace_exact" : "explicit_map",
      );
    }
    const elapsed = performance.now() - started;
    spy.mock.restore();
    assert.equal(realpaths, 1136);
    assert.ok(
      elapsed < 2000,
      `10,000 attributions took ${elapsed.toFixed(1)} ms`,
    );
    t.diagnostic(
      `10,000 attributions: ${elapsed.toFixed(1)} ms; path normalizations: ${realpaths}`,
    );
  } finally {
    f.cleanup();
  }
});
