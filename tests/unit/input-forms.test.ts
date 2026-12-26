import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { startMcpHttpServer } from "../../src/agent/mcp/http";
import { WorkflowRuntime } from "../../src/backend/workflow/runtime";
import { startWorkflowServer } from "../../src/middleware/workflow-http/server";
import { workflowRequest } from "../../src/backend/workflow/client";
const form = {
  version: 1,
  title: "Shared fixture form",
  introduction: "Use original words",
  facts: [],
  questions: [
    { id: "q", section: "Memory", prompt: "What happened?", images: [] },
    { id: "unknown", section: "Unknown", prompt: "Remember?", images: [] },
  ],
};
const answers = [
  {
    questionId: "q",
    status: "answered",
    text: "진짜 소스가 킥!!\n사진도 확인해줘.",
  },
  { questionId: "unknown", status: "unknown", text: "" },
];
test("a list of forms can be read in parts, newest first", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "form-pages-"));
  const rt = await WorkflowRuntime.open(path.join(root, "db"));
  try {
    const ids: string[] = [];
    for (const projectId of ["content:a", "content:b", "content:a", "content:a"])
      ids.unshift((await rt.createForm({ workspace: root, projectId, form })).formId);
    const page = (input: object) => {
      const { forms, ...rest } = rt.listForms(input);
      return { ...rest, ids: forms.map(({ formId }) => formId) };
    };
    assert.deepEqual(page({}), { ids });
    assert.deepEqual(page({ limit: 3 }), { total: 4, nextOffset: 3, ids: ids.slice(0, 3) });
    assert.deepEqual(page({ limit: 3, offset: 3 }), { total: 4, nextOffset: null, ids: ids.slice(3) });
    assert.deepEqual(page({ projectId: "content:a", limit: 2 }), { total: 3, nextOffset: 2, ids: ids.slice(0, 2) });
  } finally {
    await rt.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("session forms do not create workflows; IDs are idempotent, answers survive restart and bind to dashboard without copies", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "shared-forms-"));
  let rt = await WorkflowRuntime.open(path.join(root, "db"));
  try {
    await writeFile(path.join(root, "source.md"), "Synthetic source");
    const input = {
      formId: randomUUID(),
      workspace: root,
      projectId: "content:fixture",
      form,
      sourceFiles: ["source.md"],
    };
    let f = await rt.createForm(input);
    assert.equal((await rt.list()).length, 0);
    assert.equal((await rt.createForm(input)).formId, f.formId);
    await assert.rejects(
      rt.createForm({ ...input, form: { ...form, title: "changed" } }),
      /FORM_ID_CONFLICT/,
    );
    f = await rt.saveForm({
      formId: f.formId,
      expectedRevision: 0,
      answers: [answers[0]],
    });
    await assert.rejects(
      rt.saveForm({ formId: f.formId, expectedRevision: 0, answers }),
      /STALE_FORM/,
    );
    await rt.close();
    rt = await WorkflowRuntime.open(path.join(root, "db"));
    assert.equal(
      rt.getForm({ formId: f.formId }).answers[0].text,
      answers[0].text,
    );
    f = await rt.saveForm({
      formId: f.formId,
      expectedRevision: 1,
      answers,
      submit: true,
    });
    const output = rt.formResults({ formId: f.formId });
    assert.equal(output.responses[1].status, "unknown");
    assert.equal(output.responses[0].text, answers[0].text);
    const snap = JSON.parse(
      await readFile(path.join(root, f.exports[0]), "utf8"),
    );
    assert.deepEqual(snap.answers, answers);
    const r = await rt.create({
      title: "Dashboard continuation",
      workspace: root,
      instructions: "fixture",
      trackedFiles: ["source.md"],
      inputFormId: f.formId,
    });
    assert.equal(r.stage, "requests");
    assert.equal(r.experience!.formId, f.formId);
    assert.deepEqual(r.experience!.answers, answers);
    assert.equal(rt.listForms({}).forms.length, 1);
    await assert.rejects(
      rt.create({
        title: "duplicate binding",
        workspace: root,
        instructions: "fixture",
        trackedFiles: ["source.md"],
        inputFormId: f.formId,
      }),
      /FORM_BOUND/,
    );
    await writeFile(path.join(root, "result.md"), "Result applied");
    const pending = rt.waitForm({
      formId: f.formId,
      afterRevision: f.revision,
      timeoutMs: 1000,
    });
    const applied = await rt.applyForm({
      formId: f.formId,
      expectedRevision: f.revision,
      summary: "Original user wording applied",
      evidence: ["result.md"],
    });
    assert.equal((await pending).reason, "change");
    assert.equal(
      (
        await rt.waitForm({
          formId: f.formId,
          afterRevision: applied.revision,
          timeoutMs: 1,
        })
      ).reason,
      "timeout",
    );
    assert.equal(applied.applications[0].submissionRevision, f.revision);
    assert.equal(
      (await rt.formArtifact({ formId: f.formId, path: "result.md" })).text,
      "Result applied",
    );
    await assert.rejects(
      rt.formArtifact({ formId: f.formId, path: "source.md" }),
      /Unregistered/,
    );
    await writeFile(path.join(root, "result.md"), "Changed result");
    await assert.rejects(
      rt.formArtifact({ formId: f.formId, path: "result.md" }),
      /STALE_ARTIFACT/,
    );
    assert.equal(applied.answers[0].text, answers[0].text);
    await assert.rejects(
      rt.applyForm({
        formId: f.formId,
        expectedRevision: f.revision,
        summary: "stale",
        evidence: ["result.md"],
      }),
      /STALE_FORM/,
    );
  } finally {
    await rt.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("blank optional answers submit as unanswered in results and exports", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "optional-answers-"));
  const rt = await WorkflowRuntime.open(path.join(root, "db"));
  try {
    const questions = ["untouched", "cleared", "spaces"].map((id) => ({
      id, section: "Memory", prompt: id, required: false, images: [],
    }));
    const { formId } = await rt.createForm({ workspace: root, form: { ...form, questions } });
    const blanks = [
      { questionId: "cleared", status: "answered", text: "" },
      { questionId: "spaces", status: "answered", text: " \t " },
    ];
    const draft = await rt.saveForm({ formId, expectedRevision: 0, answers: blanks });
    assert.deepEqual(draft.answers, blanks);
    const submitted = await rt.saveForm({
      formId, expectedRevision: draft.revision, answers: draft.answers, submit: true,
    });
    assert.equal(submitted.status, "submitted");
    assert.deepEqual(submitted.answers, []);
    assert.deepEqual(
      rt.formResults({ formId }).responses.map(({ questionId, status, text }) => ({ questionId, status, text })),
      questions.map(({ id }) => ({ questionId: id, status: "unanswered", text: "" })),
    );
    const [json, markdown] = await Promise.all(submitted.exports.map((file) => readFile(path.join(root, file), "utf8")));
    assert.deepEqual(JSON.parse(json).answers, []);
    for (const { prompt } of questions) assert.ok(markdown.includes(`## ${prompt}\n\n상태: unanswered\n`));
  } finally {
    await rt.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("required questions keep the missing and blank answer errors", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "required-answer-"));
  const rt = await WorkflowRuntime.open(path.join(root, "db"));
  try {
    const { formId } = await rt.createForm({ workspace: root, form });
    const input = { formId, expectedRevision: 0, submit: true };
    await assert.rejects(rt.saveForm({ ...input, answers: [] }), {
      message: "답변하거나 기억나지 않음·본문 제외를 선택해주세요: What happened?",
    });
    await assert.rejects(rt.saveForm({ ...input, answers: [{ ...answers[0], text: " " }] }), {
      message: "빈 답변: What happened?",
    });
  } finally {
    await rt.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("real HTTP MCP and forms CLI share create/save/results/apply/open with HTTP and no workflow", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "forms-mcp-"));
  const opened: string[] = [];
  const h = await startWorkflowServer({
    root: path.join(root, "db"),
    port: 0,
    openForm: async (id) => {
      opened.push(id);
      return {};
    },
  });
  const client = new Client({ name: "forms-test", version: "1" });
  const mcp = await startMcpHttpServer({
    port: 0,
    dispatch: async () => ({}),
    workflow: (action, input) => workflowRequest(action, input, h.url),
  });
  const transport = new StreamableHTTPClientTransport(new URL(mcp.workflowUrl));
  const cli = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          ["--import", "tsx", "src/agent/workflow/forms-cli.ts", ...args],
          {
            cwd: process.cwd(),
            env: { ...process.env, REELS_WORKFLOW_URL: h.url },
          },
        )
      ).stdout,
    );
  try {
    await writeFile(
      path.join(root, "create.json"),
      JSON.stringify({
        workspace: root,
        form: { ...form, questions: [...form.questions, { id: "extra", section: "Extra", prompt: "Anything else?", required: false }] },
      }),
    );
    const f = await cli("create", path.join(root, "create.json"));
    assert.equal((await cli("list")).forms[0].formId,f.formId);
    await writeFile(path.join(root,"partial.json"),JSON.stringify({formId:f.formId,expectedRevision:0,answers:[answers[0]],submit:false}));
    await cli("save",path.join(root,"partial.json"));
    assert.equal((await cli("wait",f.formId,"1","0")).reason,"timeout");
    await client.connect(transport);
    const tools = await client.listTools();
    assert(tools.tools.some((t) => t.name === "reels_form_results"));
    const awaiting = client.callTool({name:"reels_form_wait",arguments:{formId:f.formId,afterRevision:1,timeoutMs:1000}});
    const saved = await client.callTool({
      name: "reels_form_save",
      arguments: {
        formId: f.formId,
        expectedRevision: 1,
        answers: [answers[1]],
        fillMissing: true,
        submit: false,
      },
    });
    assert(!saved.isError);
    assert.equal(((await awaiting).structuredContent as any).reason, "change");
    const preview = await cli("get", f.formId);
    assert.equal(preview.status, "draft");
    assert.deepEqual(preview.answers, answers);
    await writeFile(path.join(root, "submit.json"), JSON.stringify({
      formId: f.formId,
      expectedRevision: preview.revision,
      answers: [...preview.answers, { questionId: "extra", status: "answered", text: " " }],
      submit: true,
    }));
    await cli("save", path.join(root, "submit.json"));
    assert.equal((await cli("sync", f.formId)).revision, 3);
    const out = await cli("results", f.formId);
    assert.equal(out.responses[0].text, answers[0].text);
    assert.equal(out.responses[2].status, "unanswered");
    assert.equal((await workflowRequest("list", {}, h.url)).runs.length, 0);
    const openedLink = await cli("open", f.formId);
    assert.equal(openedLink.opened, false);
    assert(openedLink.url.includes("form=" + f.formId));
    await cli("open", f.formId, "--desktop");
    assert.deepEqual(opened, [f.formId]);
    await writeFile(path.join(root, "result.md"), "Actual result");
    await writeFile(
      path.join(root, "apply.json"),
      JSON.stringify({
        formId: f.formId,
        expectedRevision: 3,
        summary: "Done",
        evidence: ["result.md"],
      }),
    );
    await cli("apply", path.join(root, "apply.json"));
    const latest = await client.callTool({
      name: "reels_form_get",
      arguments: { formId: f.formId },
    });
    assert.equal((latest.structuredContent as any).applications.length, 1);
    const bad = await fetch(h.url + "/api/workflows/form-save", {
      method: "POST",
      headers: {
        Origin: "https://foreign.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    assert.equal(bad.status, 403);
  } finally {
    await client.close();
    await mcp.close();
    await h.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("conversation intake stages missing answers only; no submit, stale overwrite or duplicate", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "voice-intake-"));
  const rt = await WorkflowRuntime.open(path.join(root, "db"));
  try {
    const f = await rt.createForm({
      workspace: root,
      projectId: "content:fixture",
      form: {
        ...form,
        questions: [...form.questions, { id: "omit", section: "Privacy", prompt: "Publish?", images: [] }],
      },
    });
    const omitted = { questionId: "omit", status: "omit", text: "" };
    const prior = await rt.saveForm({
      formId: f.formId,
      expectedRevision: f.revision,
      answers: [answers[0], omitted],
    });
    const input = {
      formId: f.formId,
      expectedRevision: prior.revision,
      answers: [answers[1]],
      fillMissing: true,
    };
    await assert.rejects(rt.saveForm({ ...input, submit: true }), /DRAFT_ONLY/);
    await assert.rejects(
      rt.saveForm({ ...input, expectedRevision: f.revision }),
      /STALE_FORM/,
    );
    await assert.rejects(
      rt.saveForm({
        ...input,
        answers: [answers[1], { ...answers[0], text: "conflicting" }],
      }),
      /ANSWER_CONFLICT/,
    );
    await assert.rejects(
      rt.saveForm({ ...input, answers: [answers[1], { ...omitted, status: "answered", text: "keep private" }] }),
      /ANSWER_CONFLICT/,
    );
    assert.deepEqual(rt.getForm({ formId: f.formId }).answers, [answers[0], omitted]);
    const staged = await rt.saveForm(input);
    assert.equal(staged.status, "draft");
    assert.deepEqual(staged.exports, []);
    assert.deepEqual(staged.answers, [answers[0], omitted, answers[1]]);
    const replay = await rt.saveForm({
      ...input,
      expectedRevision: staged.revision,
    });
    assert.equal(replay.revision, staged.revision);
    const resolvedText = "아 맞다, 바삭했어!\n사진도 다시 확인해줘.";
    const resolution = {
      ...input,
      expectedRevision: staged.revision,
      answers: [{ ...answers[1], status: "answered", text: resolvedText }],
    };
    const results = await Promise.allSettled([rt.saveForm(resolution), rt.saveForm(resolution)]);
    assert.equal(results[0].status, "fulfilled");
    assert.equal(results[1].status, "rejected");
    assert.match(String((results[1] as PromiseRejectedResult).reason), /STALE_FORM/);
    const resolved = rt.getForm({ formId: f.formId });
    assert.deepEqual(resolved.answers, [answers[0], omitted, resolution.answers[0]]);
    const submitted = await rt.saveForm({
      formId: f.formId,
      expectedRevision: resolved.revision,
      answers: resolved.answers,
      submit: true,
    });
    assert.equal(submitted.status, "submitted");
    const output = rt.formResults({ formId: f.formId });
    assert.equal(output.responses[0].text, answers[0].text);
    assert.equal(output.responses[1].text, resolvedText);
    assert.equal(output.responses[2].status, "omit");
  } finally {
    await rt.close();
    await rm(root, { recursive: true, force: true });
  }
});
