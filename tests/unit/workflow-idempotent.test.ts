import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { WorkflowRuntime } from "../../src/backend/workflow/runtime";
import type { WorkflowRun } from "../../src/domain/workflow/workflow";

const sharedDefinition = (reviewOutputs = ["reviews/check-{attempt}.md"]) => ({
  version: 1,
  id: "shared-fixture",
  title: "Shared fixture",
  entry: "prepare",
  steps: [
    {
      id: "prepare",
      title: "Prepare",
      kind: "task",
      instruction: "Build the scene list and missing questions",
      inputs: ["brief.md"],
      outputs: ["evidence/media-scenes.json", "experience-form.json"],
      completion: ["Scenes listed"],
      on: { done: "experience" },
    },
    {
      id: "experience",
      title: "Experience",
      kind: "input",
      instruction: "Answer",
      formFile: "experience-form.json",
      completion: ["Submitted"],
      on: { done: "draft" },
    },
    {
      id: "draft",
      title: "Draft",
      kind: "task",
      instruction: "Compose",
      inputs: ["evidence/media-scenes.json"],
      outputs: ["article.md", "evidence/story-media-plan.json"],
      completion: ["Every scene decided"],
      on: { done: "check" },
    },
    {
      id: "check",
      title: "Check",
      kind: "review",
      instruction: "Review",
      inputs: ["article.md"],
      outputs: reviewOutputs,
      completion: ["Reviewed"],
      on: { pass: "$complete", revise: "draft" },
    },
  ],
});
const form = (questions = ["q1"]) => ({
  version: 1,
  title: "Synthetic form",
  introduction: "",
  facts: [],
  questions: questions.map((id) => ({
    id,
    section: "S",
    prompt: `Prompt ${id}`,
  })),
});
const scenes = {
  version: 1,
  scenes: [
    {
      id: "s1",
      source: "synthetic",
      preview: "media/s1.png",
      observed: "a shape",
    },
  ],
};
const plan = (sceneId = "s1") => ({
  version: 1,
  inventory: "evidence/media-scenes.json",
  decisions: [
    {
      sceneId,
      decision: "use",
      reason: "fits",
      handling: "keep",
      group: "g1",
      role: "opening",
    },
  ],
});

async function fixture(reviewOutputs?: string[]) {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-shared-"));
  const workspace = path.join(root, "research", "post");
  await mkdir(path.join(root, "workflows"), { recursive: true });
  await mkdir(path.join(workspace, "evidence"), { recursive: true });
  await mkdir(path.join(workspace, "media"), { recursive: true });
  await mkdir(path.join(workspace, "reviews"), { recursive: true });
  await writeFile(path.join(workspace, "brief.md"), "synthetic brief");
  const definitionFile = path.join(root, "workflows", "blog.yaml");
  await writeFile(definitionFile, stringify(sharedDefinition(reviewOutputs)));
  const runtime = await WorkflowRuntime.open(path.join(root, "db"));
  const input = {
    title: "Shared run",
    workspace,
    definitionFile,
    instructions: "Synthetic",
    trackedFiles: ["brief.md"],
  };
  const put = (file: string, data: unknown) =>
    writeFile(
      path.join(workspace, file),
      typeof data === "string" ? data : JSON.stringify(data),
    );
  return { root, workspace, definitionFile, runtime, input, put };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;
async function writeMediaInventory(f: Fixture) {
  await f.put("media/s1.png", "png-bytes");
  await f.put("evidence/media-scenes.json", scenes);
}
async function submitAnswers(f: Fixture, questions = ["q1"]) {
  const created = await f.runtime.createForm({
    workspace: f.workspace,
    form: form(questions),
  });
  return f.runtime.saveForm({
    formId: created.formId,
    expectedRevision: created.revision,
    answers: questions.map((questionId) => ({
      questionId,
      status: "answered",
      text: `answer ${questionId}`,
    })),
    submit: true,
  });
}
async function submit(
  f: Fixture,
  run: WorkflowRun,
  outcome: "done" | "pass" | "revise",
  evidence = run.task!.step!.outputs,
) {
  return f.runtime.submit({
    runId: run.runId,
    taskId: run.task!.taskId,
    outcome,
    summary: "synthetic",
    evidence,
  });
}
const isStaleButNotAlreadyRecorded = (e: Error) =>
  /STALE_TASK/.test(e.message) && !/ALREADY/.test(e.message);

test("shared definition loads from a workflows/ folder of a workspace ancestor and keeps its snapshot", async () => {
  const f = await fixture();
  try {
    const validated = await f.runtime.validateDefinition({
      workspace: f.workspace,
      definitionFile: f.definitionFile,
    });
    assert.equal(validated.definition.id, "shared-fixture");
    assert.deepEqual(validated.skippable, { skipped: [], startsAt: "prepare" });
    const run = await f.runtime.create(f.input);
    assert.equal(run.definition!.file, f.definitionFile);
    assert.equal(run.definition!.sha256, validated.sha256);
    assert.equal(run.stepId, "prepare");
  } finally {
    await f.runtime.close();
  }
});

test("shared definition boundary rejects paths outside <ancestor>/workflows and symlink escapes", async () => {
  const f = await fixture();
  try {
    const outside = await mkdtemp(path.join(tmpdir(), "workflow-outside-"));
    const yaml = stringify(sharedDefinition());
    await mkdir(path.join(outside, "workflows"));
    await writeFile(path.join(outside, "workflows", "x.yaml"), yaml);
    await mkdir(path.join(f.root, "other"));
    await writeFile(path.join(f.root, "other", "x.yaml"), yaml);
    await mkdir(path.join(f.root, "workflows", "nested"));
    await writeFile(path.join(f.root, "workflows", "nested", "x.yaml"), yaml);
    await writeFile(path.join(outside, "secret.yaml"), yaml);
    await symlink(
      path.join(outside, "secret.yaml"),
      path.join(f.root, "workflows", "link.yaml"),
    );
    await mkdir(path.join(f.workspace, "workflows"));
    await writeFile(path.join(f.workspace, "workflows", "x.yaml"), yaml);
    const reject = (definitionFile: string, pattern: RegExp) =>
      assert.rejects(
        f.runtime.validateDefinition({
          workspace: f.workspace,
          definitionFile,
        }),
        pattern,
      );
    await reject(path.join(outside, "workflows", "x.yaml"), /SHARED_DEFINITION/);
    await reject(path.join(f.root, "other", "x.yaml"), /SHARED_DEFINITION/);
    await reject(
      path.join(f.root, "workflows", "nested", "x.yaml"),
      /SHARED_DEFINITION/,
    );
    await reject(path.join(f.root, "workflows", "link.yaml"), /SHARED_DEFINITION/);
    const definitionInWorkspaceNotAncestor = path.join(f.workspace, "workflows", "x.yaml");
    await reject(definitionInWorkspaceNotAncestor, /SHARED_DEFINITION/);
    await reject(f.root + "/research/../workflows/blog.yaml", /normalized/);
    await reject(path.join(f.root, "workflows", "missing.yaml"), /not found/);
    await writeFile(path.join(f.root, "workflows", "notes.txt"), yaml);
    await reject(path.join(f.root, "workflows", "notes.txt"), /normalized/);
  } finally {
    await f.runtime.close();
  }
});

test("a new run skips completed leading steps with recorded evidence, but never the review", async () => {
  const f = await fixture();
  try {
    await writeMediaInventory(f);
    await submitAnswers(f);
    await f.put("article.md", "draft text");
    await f.put("evidence/story-media-plan.json", plan());
    const reviewOutputFromEarlierRun = "reviews/check-4.md";
    await f.put(reviewOutputFromEarlierRun, "old review");
    const preview = await f.runtime.validateDefinition({
      workspace: f.workspace,
      definitionFile: f.definitionFile,
    });
    assert.deepEqual(
      preview.skippable.skipped.map((s) => s.stepId),
      ["prepare", "experience", "draft"],
    );
    assert.equal(preview.skippable.startsAt, "check");
    let run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "check");
    assert.equal(run.stage, "review");
    assert.deepEqual(
      run.history.map((h) => [h.stepId, h.outcome]),
      [
        ["prepare", "skipped"],
        ["experience", "skipped"],
        ["draft", "skipped"],
      ],
    );
    const answersAdoptedInPlaceOfForm = Object.keys(run.history[0].evidence).filter((file) =>
      file.startsWith("experience-answers-"),
    );
    assert.equal(answersAdoptedInPlaceOfForm.length, 2);
    assert.ok(run.history[0].evidence["media/s1.png"]);
    assert.ok(run.history[2].evidence["evidence/story-media-plan.json"]);
    assert.ok(run.trackedFiles.includes("article.md"));
    assert.equal(run.experience, undefined);
    assert.deepEqual(
      (await f.runtime.context({ runId: run.runId })).submit?.outcomes,
      ["pass", "revise", "blocked", "cancel"],
    );
    run = await submit(f, run, "pass");
    assert.equal(run.status, "ready");
  } finally {
    await f.runtime.close();
  }
});

test("invalid or missing outputs stop skipping; skipCompleted:false keeps the full run", async () => {
  const f = await fixture();
  try {
    let run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "prepare");
    assert.equal(run.history.length, 0);
    await writeMediaInventory(f);
    await submitAnswers(f);
    await f.put("article.md", "draft text");
    const planMissingInventoryScene = plan("unknown");
    await f.put("evidence/story-media-plan.json", planMissingInventoryScene);
    run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "draft");
    assert.equal(run.history.length, 2);
    const scenesWithMissingPreview = {
      ...scenes,
      scenes: [{ ...scenes.scenes[0], preview: "media/none.png" }],
    };
    await f.put("evidence/media-scenes.json", scenesWithMissingPreview);
    run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "prepare");
    await writeMediaInventory(f);
    run = await f.runtime.create({ ...f.input, skipCompleted: false });
    assert.equal(run.stepId, "prepare");
    assert.equal(run.history.length, 0);
  } finally {
    await f.runtime.close();
  }
});

test("an input step is skipped mid-run only when submitted answers cover every current question", async () => {
  const f = await fixture();
  try {
    await submitAnswers(f, ["q1", "q2"]);
    const runWithoutMediaScenes = await f.runtime.create(f.input);
    assert.equal(runWithoutMediaScenes.stepId, "prepare");
    await writeMediaInventory(f);
    await f.put("experience-form.json", form(["q2"]));
    const run = await submit(f, runWithoutMediaScenes, "done");
    assert.equal(run.stepId, "draft");
    assert.deepEqual(run.history.at(-1)?.outcome, "skipped");
    assert.equal(run.history.at(-1)?.stepId, "experience");
    assert.equal(run.experience, undefined);

    const formWithUnansweredQuestion = form(["q2", "q3"]);
    await f.put("experience-form.json", formWithUnansweredQuestion);
    const mixed = await f.runtime.create(f.input);
    assert.deepEqual(
      mixed.history.map((h) => [h.stepId, h.outcome]),
      [["prepare", "skipped"]],
    );
    assert.equal(mixed.stepId, "experience");
    assert.ok(mixed.experience);
  } finally {
    await f.runtime.close();
  }
});

test("re-submitting the same result leaves the run unchanged and says it was already recorded", async () => {
  const f = await fixture();
  try {
    let run = await f.runtime.create({ ...f.input, skipCompleted: false });
    await writeMediaInventory(f);
    await f.put("experience-form.json", form());
    const first = run;
    run = await submit(f, first, "done");
    assert.equal(run.stepId, "experience");
    await assert.rejects(submit(f, first, "done"), /ALREADY_RECORDED/);
    const after = await f.runtime.get({ runId: run.runId });
    assert.equal(after.sequence, run.sequence);
    assert.equal(after.history.length, run.history.length);
    assert.equal(after.task!.taskId, run.task!.taskId);
    const differentEvidence = ["evidence/media-scenes.json"];
    await assert.rejects(
      submit(f, first, "done", differentEvidence),
      isStaleButNotAlreadyRecorded,
    );
    await f.put("evidence/media-scenes.json", {
      ...scenes,
      scenes: [{ ...scenes.scenes[0], observed: "changed" }],
    });
    await assert.rejects(
      submit(f, first, "done"),
      isStaleButNotAlreadyRecorded,
    );
  } finally {
    await f.runtime.close();
  }
});

test("task steps with {attempt} outputs are never skipped, matching the preview", async () => {
  const f = await fixture();
  try {
    const d: any = sharedDefinition();
    d.steps[2].outputs = ["drafts/draft-{attempt}.md"];
    await writeFile(f.definitionFile, stringify(d));
    await writeMediaInventory(f);
    await submitAnswers(f);
    await mkdir(path.join(f.workspace, "drafts"));
    for (const n of [1, 2, 3, 4]) await f.put(`drafts/draft-${n}.md`, "old");
    const preview = await f.runtime.validateDefinition({
      workspace: f.workspace,
      definitionFile: f.definitionFile,
    });
    assert.equal(preview.skippable.startsAt, "draft");
    const run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "draft");
    assert.ok(run.trackedFiles.includes("brief.md"));
  } finally {
    await f.runtime.close();
  }
});

test("a step is not skipped when the next step's inputs are missing", async () => {
  const f = await fixture();
  try {
    const d: any = sharedDefinition();
    d.steps[3].inputs = ["article.md", "missing.md"];
    await writeFile(f.definitionFile, stringify(d));
    await writeMediaInventory(f);
    await submitAnswers(f);
    await f.put("article.md", "draft text");
    await f.put("evidence/story-media-plan.json", plan());
    const run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "draft");
    assert.equal(run.status, "waiting");
    assert.ok(run.task);
  } finally {
    await f.runtime.close();
  }
});

function inputFirstDefinition() {
  const d: any = sharedDefinition();
  d.entry = "experience";
  d.steps = d.steps.slice(1);
  return d;
}
async function useInputFirstDefinition(f: Fixture, inputs: string[] = []) {
  const d = inputFirstDefinition();
  d.steps[0].inputs = inputs;
  await writeFile(f.definitionFile, stringify(d));
}
const preview = (f: Fixture) =>
  f.runtime
    .validateDefinition({
      workspace: f.workspace,
      definitionFile: f.definitionFile,
    })
    .then((v) => v.skippable);

async function replaceFormWithDanglingSymlink(f: Fixture) {
  const formFile = path.join(f.workspace, "experience-form.json");
  await rm(formFile);
  await symlink(path.join(f.workspace, "gone.json"), formFile);
}
async function assertInvalidFormKeepsPrepareStep() {
  const f = await fixture();
  try {
    await writeMediaInventory(f);
    await submitAnswers(f);
    await f.put("experience-form.json", "{ not json");
    assert.equal((await preview(f)).startsAt, "prepare");
    assert.equal((await f.runtime.create(f.input)).stepId, "prepare");
  } finally {
    await f.runtime.close();
  }
}

test("a present but invalid form is not treated as missing", async () => {
  const f = await fixture();
  try {
    await useInputFirstDefinition(f);
    await submitAnswers(f);
    await f.put("experience-form.json", "{ not json");
    assert.equal((await preview(f)).startsAt, "experience");
    await assert.rejects(f.runtime.create(f.input));
    await f.put("experience-form.json", { version: 1, title: "no questions" });
    assert.equal((await preview(f)).startsAt, "experience");
    await replaceFormWithDanglingSymlink(f);
    assert.equal((await preview(f)).startsAt, "experience");
    await assertInvalidFormKeepsPrepareStep();
  } finally {
    await f.runtime.close();
  }
});

test("an input step with a missing declared input is not skipped", async () => {
  const f = await fixture();
  try {
    await useInputFirstDefinition(f, ["missing.md"]);
    await submitAnswers(f);
    await f.put("experience-form.json", form());
    assert.deepEqual(await preview(f), { skipped: [], startsAt: "experience" });
    await assert.rejects(f.runtime.create(f.input), /missing\.md|ENOENT/);
    assert.equal((await f.runtime.list()).length, 0, "failed creation records no skipped run");
  } finally {
    await f.runtime.close();
  }
});

async function completeDraft(f: Fixture, run: WorkflowRun) {
  await f.put("article.md", "draft");
  await f.put("evidence/story-media-plan.json", plan());
  return submit(f, run, "done");
}

test("a skipped input step tracks its form file and question images", async () => {
  const f = await fixture();
  try {
    await useInputFirstDefinition(f);
    const questionImage = "media/s1.png";
    await f.put(questionImage, "png-bytes");
    const withImage = form();
    (withImage.questions[0] as any).images = [
      { path: questionImage, caption: "synthetic" },
    ];
    const created = await f.runtime.createForm({
      workspace: f.workspace,
      form: withImage,
    });
    await f.runtime.saveForm({
      formId: created.formId,
      expectedRevision: created.revision,
      answers: [{ questionId: "q1", status: "answered", text: "a" }],
      submit: true,
    });
    await f.put("experience-form.json", withImage);
    const [draftInput] = sharedDefinition().steps[2].inputs!;
    await f.put(draftInput, scenes);
    const run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "draft");
    const evidence = run.history[0].evidence;
    assert.ok(evidence["experience-form.json"]);
    assert.ok(evidence[questionImage]);
    assert.ok(run.trackedFiles.includes(questionImage));
    const reviewRun = await completeDraft(f, run);
    assert.equal(reviewRun.stepId, "check");
    await f.put(questionImage, "changed-bytes");
    for (const file of reviewRun.task!.step!.outputs) await f.put(file, "review");
    await assert.rejects(submit(f, reviewRun, "pass"), /STALE_INPUT/);
  } finally {
    await f.runtime.close();
  }
});

test("preview and run creation agree when the next step's inputs are missing", async () => {
  const f = await fixture();
  try {
    const d: any = sharedDefinition();
    d.steps[3].inputs = ["article.md", "missing.md"];
    await writeFile(f.definitionFile, stringify(d));
    await writeMediaInventory(f);
    await submitAnswers(f);
    await f.put("article.md", "draft text");
    await f.put("evidence/story-media-plan.json", plan());
    const p = await preview(f);
    const run = await f.runtime.create(f.input);
    assert.equal(p.startsAt, "draft");
    assert.equal(run.stepId, p.startsAt);
    assert.deepEqual(
      run.history.map((h) => h.stepId),
      p.skipped.map((s) => s.stepId),
    );
  } finally {
    await f.runtime.close();
  }
});

function stopBeforeSkipsAdvance(runtime: WorkflowRuntime) {
  (runtime as any).advanceAdopted = async () => {};
}
async function createUnrecoverablePendingSkip(f: Fixture) {
  const workspace = path.join(f.root, "research", "broken");
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, "brief.md"), "b");
  await mkdir(path.join(workspace, "evidence"));
  await writeFile(
    path.join(workspace, "evidence", "media-scenes.json"),
    JSON.stringify({ ...scenes, scenes: [{ ...scenes.scenes[0], preview: "brief.md" }] }),
  );
  await mkdir(path.join(f.root, "workflows"), { recursive: true });
  const definitionFile = path.join(f.root, "workflows", "input-first.yaml");
  await writeFile(definitionFile, stringify(inputFirstDefinition()));
  const created = await f.runtime.createForm({ workspace, form: form() });
  const saved = await f.runtime.saveForm({
    formId: created.formId,
    expectedRevision: created.revision,
    answers: [{ questionId: "q1", status: "answered", text: "a" }],
    submit: true,
  });
  const run = await f.runtime.create({ ...f.input, workspace, definitionFile });
  return {
    run,
    async deleteSubmittedAnswers() {
      for (const file of saved.exports) await rm(path.join(workspace, file));
    },
  };
}

test("a pending skip left by a stop is judged again on open, and one failing run does not block others", async () => {
  const f = await fixture();
  const db = path.join(f.root, "db");
  await writeMediaInventory(f);
  await submitAnswers(f);
  stopBeforeSkipsAdvance(f.runtime);
  const stale = await f.runtime.create(f.input);
  assert.ok(stale.task?.adopt);
  const unrecoverable = await createUnrecoverablePendingSkip(f);
  assert.ok(unrecoverable.run.task?.adopt);
  await f.runtime.close();
  await f.put("evidence/media-scenes.json", "{ broken");
  await unrecoverable.deleteSubmittedAnswers();
  const errors = console.error;
  console.error = () => {};
  let runtime: WorkflowRuntime;
  try {
    runtime = await WorkflowRuntime.open(db);
  } finally {
    console.error = errors;
  }
  try {
    const run = await runtime.get({ runId: stale.runId });
    assert.equal(run.stepId, "prepare");
    assert.equal(run.history.length, 0);
    assert.equal(run.task?.adopt, undefined);
    assert.ok(run.task);
    const runLeftForRestart = await runtime.get({ runId: unrecoverable.run.runId });
    assert.equal(runLeftForRestart.history.length, 0);
  } finally {
    await runtime.close();
  }
});

test("built-in (non-YAML) runs never report ALREADY_RECORDED", async () => {
  const f = await fixture();
  try {
    let run = await f.runtime.create({
      title: "Built-in",
      workspace: f.workspace,
      instructions: "Synthetic",
      trackedFiles: ["brief.md"],
    });
    const first = run;
    await f.put("notes.md", "prepared");
    const body = {
      runId: run.runId,
      taskId: first.task!.taskId,
      outcome: "done" as const,
      summary: "synthetic",
      evidence: ["notes.md"],
    };
    run = await f.runtime.submit(body);
    assert.notEqual(run.task!.taskId, first.task!.taskId);
    for (const evidence of [["notes.md"], []])
      await assert.rejects(
        f.runtime.submit({ ...body, evidence }),
        isStaleButNotAlreadyRecorded,
      );
  } finally {
    await f.runtime.close();
  }
});

test("a step is not skipped when the next step's input exists but cannot be read", async () => {
  const f = await fixture();
  const locked = path.join(f.workspace, "locked.md");
  try {
    const d: any = sharedDefinition();
    d.steps[3].inputs = ["article.md", "locked.md"];
    await writeFile(f.definitionFile, stringify(d));
    await writeMediaInventory(f);
    await submitAnswers(f);
    await f.put("article.md", "draft text");
    await f.put("evidence/story-media-plan.json", plan());
    await f.put("locked.md", "unreadable");
    await chmod(locked, 0o000);
    const p = await preview(f);
    assert.equal(p.startsAt, "draft");
    const run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "draft");
    assert.equal(run.status, "waiting");
    assert.ok(run.task && !run.task.adopt);
    assert.equal(run.history.find((h) => h.stepId === "draft"), undefined);
  } finally {
    await chmod(locked, 0o600).catch(() => {});
    await f.runtime.close();
  }
});

test("question images follow form registration rules (JPEG/PNG/WebP under 4 MB) before skipping", async () => {
  for (const [image, bytes] of [
    ["media/q.gif", "gif-bytes"],
    ["media/q.png", Buffer.alloc(4_000_001)],
  ] as const) {
    const f = await fixture();
    try {
      await useInputFirstDefinition(f);
      await writeMediaInventory(f);
      await writeFile(path.join(f.workspace, image), bytes);
      await submitAnswers(f);
      const withImage = form();
      (withImage.questions[0] as any).images = [
        { path: image, caption: "synthetic" },
      ];
      await f.put("experience-form.json", withImage);
      assert.deepEqual(await preview(f), {
        skipped: [],
        startsAt: "experience",
      });
      await assert.rejects(f.runtime.create(f.input), /JPEG\/PNG\/WebP/);
      assert.equal((await f.runtime.list()).length, 0, "failed creation records no skipped run");
    } finally {
      await f.runtime.close();
    }
  }
});

async function whileUnreadable(file: string, check: () => Promise<void>) {
  await chmod(file, 0o000);
  try {
    await check();
  } finally {
    await chmod(file, 0o600).catch(() => {});
  }
}

test("a step is not skipped when its own evidence exists but cannot be read", async () => {
  const f = await fixture();
  try {
    await writeMediaInventory(f);
    await submitAnswers(f);
    await f.put("experience-form.json", form());
    const scenePreview = path.join(f.workspace, "media", "s1.png");
    await whileUnreadable(scenePreview, async () => {
      const run = await f.runtime.create(f.input);
      assert.equal(run.stepId, "prepare");
      assert.equal(run.status, "waiting");
      assert.ok(run.task && !run.task.adopt);
      assert.equal(run.history.length, 0);
    });

    const { readdir } = await import("node:fs/promises");
    const submittedMarkdown = (await readdir(f.workspace)).find((name) =>
      /^experience-answers-.*\.md$/.test(name),
    )!;
    assert.ok(submittedMarkdown);
    await whileUnreadable(path.join(f.workspace, submittedMarkdown), async () => {
      const run = await f.runtime.create(f.input);
      assert.deepEqual(
        run.history.map((h) => [h.stepId, h.outcome]),
        [["prepare", "skipped"]],
      );
      assert.equal(run.stepId, "experience");
      assert.equal(run.status, "waiting");
      assert.ok(run.experience);
    });
  } finally {
    await f.runtime.close();
  }
});
