import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  symlink,
  readFile,
  realpath,
  chmod,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { WorkflowRuntime } from "../../src/backend/workflow/runtime";
import { builtinDefinition } from "../../src/backend/workflow/definition";
import type { WorkflowRun } from "../../src/domain/workflow/workflow";
import { guidedStep } from "../../src/domain/workflow/workflow-guide";

const SYNTHETIC_DOC_TEXT = "synthetic-guide-body-that-must-not-be-stored";
const guide = (steps: Record<string, unknown>, extra = {}) =>
  stringify({ version: 1, steps, ...extra });

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "workflow-builtin-"));
  const workspace = path.join(root, "research", "post");
  for (const dir of ["evidence", "media", "reviews"])
    await mkdir(path.join(workspace, dir), { recursive: true });
  await mkdir(path.join(root, "workflows"));
  await mkdir(path.join(root, "notes"));
  await writeFile(path.join(workspace, "brief.md"), "synthetic brief");
  await writeFile(path.join(root, "notes", "style.md"), SYNTHETIC_DOC_TEXT);
  await writeFile(path.join(root, "notes", "images.md"), "image notes");
  const guideFile = path.join(root, "workflows", "guides.yaml");
  const runtime = await WorkflowRuntime.open(path.join(root, "db"));
  const input = {
    title: "Built-in run",
    workspace,
    builtinDefinition: "blog",
    instructions: "Synthetic",
    trackedFiles: ["brief.md"],
  };
  const put = (file: string, data: unknown) =>
    writeFile(
      path.join(workspace, file),
      typeof data === "string" ? data : JSON.stringify(data),
    );
  return { root, workspace, guideFile, runtime, input, put };
}

const defaultGuide = guide(
  {
    draft: {
      docs: ["notes/style.md", "notes/images.md"],
      instruction: "Synthetic local drafting rule.",
      skills: ["synthetic-skill"],
      tools: [
        {
          server: "reels_dashboard",
          name: "reels_convert_gif",
          purpose: "dup",
        },
        { server: "local", name: "local_tool", purpose: "Synthetic tool" },
      ],
    },
    image_review: { instruction: "Synthetic local review rule." },
  },
  { definition: "blog" },
);

test("the built-in blog definition is selected by name without a file in the workspace", async () => {
  const f = await fixture();
  try {
    const snapshot = builtinDefinition("blog");
    assert.deepEqual(
      snapshot.definition.steps.map((s) => [s.id, s.kind]),
      [
        ["prepare", "task"],
        ["experience", "input"],
        ["draft", "task"],
        ["image_review", "review"],
        ["text_review", "review"],
        ["layout", "task"],
        ["visual_review", "review"],
      ],
    );
    assert.equal(
      snapshot.sha256,
      createHash("sha256").update(snapshot.source).digest("hex"),
    );
    for (const step of snapshot.definition.steps.filter(
      (s) => s.kind === "review",
    ))
      assert.ok(
        step.outputs.every((o) => o.includes("{attempt}")),
        `${step.id} writes a fresh report per attempt`,
      );
    const validated = await f.runtime.validateDefinition({
      workspace: f.workspace,
      builtinDefinition: "blog",
    });
    assert.equal(validated.file, "builtin:blog");
    assert.equal(validated.guide, undefined);
    assert.deepEqual(validated.skippable, { skipped: [], startsAt: "prepare" });
    const run = await f.runtime.create(f.input);
    assert.equal(run.definition!.file, "builtin:blog");
    assert.equal(run.definition!.sha256, snapshot.sha256);
    assert.equal(run.definition!.source, snapshot.source);
    assert.equal(run.stepId, "prepare");
    const builtinInstruction = snapshot.definition.steps[0].instruction;
    assert.equal(run.task!.instruction, builtinInstruction);
    assert.deepEqual(run.task!.step!.skills, []);
    assert.equal(run.guide, undefined);
  } finally {
    await f.runtime.close();
  }
});

test("definition choice: exactly one of definitionFile and builtinDefinition; a guide needs a definition", async () => {
  const f = await fixture();
  try {
    await writeFile(
      path.join(f.root, "workflows", "x.yaml"),
      builtinDefinition("blog").source,
    );
    await assert.rejects(
      f.runtime.validateDefinition({
        workspace: f.workspace,
        builtinDefinition: "blog",
        definitionFile: path.join(f.root, "workflows", "x.yaml"),
      }),
      /exactly one/,
    );
    await assert.rejects(
      f.runtime.validateDefinition({ workspace: f.workspace }),
      /exactly one/,
    );
    await assert.rejects(
      f.runtime.validateDefinition({
        workspace: f.workspace,
        builtinDefinition: "unknown",
      }),
    );
    const { builtinDefinition: _omit, ...plain } = f.input;
    await assert.rejects(
      f.runtime.create({ ...plain, guideFile: f.guideFile }),
      /GUIDE: a guide file needs/,
    );
    await assert.rejects(
      f.runtime.create({
        ...f.input,
        definitionFile: path.join(f.root, "workflows", "x.yaml"),
      }),
      /exactly one/,
    );
  } finally {
    await f.runtime.close();
  }
});

test("a local guide is merged after the built-in instruction; documents are stored by path and hash only", async () => {
  const f = await fixture();
  try {
    await writeFile(f.guideFile, defaultGuide);
    const validated = await f.runtime.validateDefinition({
      workspace: f.workspace,
      builtinDefinition: "blog",
      guideFile: f.guideFile,
    });
    assert.deepEqual(Object.keys(validated.guide!.steps).sort(), [
      "draft",
      "image_review",
    ]);
    assert.deepEqual(
      validated.guide!.steps.draft.docs.map((d) => d.file),
      ["notes/style.md", "notes/images.md"],
    );
    assert.equal(
      validated.guide!.steps.draft.docs[0].sha256,
      createHash("sha256").update(SYNTHETIC_DOC_TEXT).digest("hex"),
    );
    const putPrepareOutputs = async () => {
      await f.put("media/s1.png", "png");
      await f.put("evidence/media-scenes.json", {
        version: 1,
        scenes: [
          {
            id: "s1",
            source: "synthetic",
            preview: "media/s1.png",
            observed: "x",
          },
        ],
      });
      await f.put("experience-form.json", syntheticForm);
    };
    await putPrepareOutputs();
    let run: WorkflowRun = await f.runtime.create({
      ...f.input,
      guideFile: f.guideFile,
      skipCompleted: false,
    });
    assert.equal(run.stepId, "prepare");
    assert.ok(
      !run.task!.instruction.includes("로컬 가이드"),
      "the guide has no entry for prepare",
    );
    run = await f.runtime.submit({
      runId: run.runId,
      taskId: run.task!.taskId,
      outcome: "done",
      summary: "synthetic",
      evidence: ["evidence/media-scenes.json", "experience-form.json"],
    });
    assert.equal(run.stepId, "experience");
    run = await f.runtime.saveExperience({
      runId: run.runId,
      taskId: run.task!.taskId,
      expectedRevision: run.experience!.revision,
      answers: [{ questionId: "q1", status: "answered", text: "synthetic" }],
      submit: true,
    });
    run = await f.runtime.get({ runId: run.runId });
    assert.equal(run.stepId, "draft");
    const builtin = builtinDefinition("blog").definition.steps.find(
      (s) => s.id === "draft",
    )!;
    const instruction = run.task!.instruction;
    assert.ok(instruction.startsWith(builtin.instruction));
    const local = instruction.slice(builtin.instruction.length);
    assert.match(local, /로컬 가이드 \(.*guides\.yaml\):/);
    assert.match(local, /Synthetic local drafting rule\./);
    const docPath = await realpath(path.join(f.root, "notes", "style.md"));
    assert.ok(local.includes(`- ${docPath}`));
    assert.equal(run.task!.step!.instruction, instruction);
    assert.deepEqual(run.task!.step!.skills, ["synthetic-skill"]);
    assert.deepEqual(
      run.task!.step!.tools.map((t) => `${t.server}/${t.name}`),
      ["reels_dashboard/reels_convert_gif", "local/local_tool"],
    );
    assert.deepEqual(run.task!.step!.outputs, builtin.outputs);
    assert.deepEqual(run.task!.step!.on, builtin.on);
    assert.equal(run.guide!.file, f.guideFile);
    assert.ok(!JSON.stringify(run).includes(SYNTHETIC_DOC_TEXT));
    await writeFile(f.guideFile, guide({ draft: { instruction: "Changed" } }));
    const afterGuideFileChanged = await f.runtime.get({ runId: run.runId });
    assert.match(afterGuideFileChanged.guide!.source, /Synthetic local drafting rule/);
  } finally {
    await f.runtime.close();
  }
});

test("a guide cannot change the flow, name unknown steps or reach outside its base", async () => {
  const f = await fixture();
  try {
    const check = async (
      source: string,
      pattern: RegExp,
      file = f.guideFile,
    ) => {
      await writeFile(f.guideFile, source);
      await assert.rejects(
        f.runtime.validateDefinition({
          workspace: f.workspace,
          builtinDefinition: "blog",
          guideFile: file,
        }),
        pattern,
      );
    };
    await check(
      guide({ publish: { instruction: "x" } }),
      /unknown step publish/,
    );
    for (const key of [
      "on",
      "outputs",
      "inputs",
      "kind",
      "completion",
      "title",
    ])
      await check(
        guide({ draft: { [key]: key === "on" ? { done: "layout" } : ["x"] } }),
        /Unrecognized key|unrecognized/i,
      );
    await check(
      stringify({ version: 1, steps: {}, entry: "draft" }),
      /Unrecognized key|unrecognized/i,
    );
    await check(
      guide({}, { definition: "other-flow" }),
      /written for definition other-flow/,
    );
    await check(guide({ draft: { docs: ["../outside.md"] } }), /normalized/);
    await check(guide({ draft: { docs: ["/etc/hosts"] } }), /normalized/);
    await check(
      guide({ draft: { docs: ["notes/missing.md"] } }),
      /GUIDE: draft documents/,
    );
    const outsideBase = await mkdtemp(
      path.join(tmpdir(), "workflow-guide-out-"),
    );
    await writeFile(path.join(outsideBase, "secret.md"), "outside");
    await symlink(
      path.join(outsideBase, "secret.md"),
      path.join(f.root, "notes", "link.md"),
    );
    await check(
      guide({ draft: { docs: ["notes/link.md"] } }),
      /escapes workspace/,
    );
    const guideOutsideBase = path.join(outsideBase, "g.yaml");
    await writeFile(guideOutsideBase, guide({}));
    await check(guide({}), /GUIDE: use a YAML file/, guideOutsideBase);
    const guideOutsideWorkflowsDir = path.join(f.root, "other", "g.yaml");
    await mkdir(path.join(f.root, "other"));
    await writeFile(guideOutsideWorkflowsDir, guide({}));
    await check(guide({}), /GUIDE: use a YAML file/, guideOutsideWorkflowsDir);
    const duplicateStepKeys =
      "version: 1\nsteps:\n  draft: {}\n  draft: {}\n";
    await check(duplicateStepKeys, /Invalid guide YAML/);
  } finally {
    await f.runtime.close();
  }
});

test("a workspace guide resolves its documents inside the workspace", async () => {
  const f = await fixture();
  try {
    await f.put("local-notes.md", "workspace notes");
    await f.put(
      "workflow.guides.yaml",
      guide({ prepare: { docs: ["local-notes.md"], skills: ["s"] } }),
    );
    const run = await f.runtime.create({
      ...f.input,
      guideFile: "workflow.guides.yaml",
    });
    assert.equal(run.guide!.base, await realpath(f.workspace));
    assert.match(run.task!.instruction, /local-notes\.md/);
    assert.deepEqual(run.task!.step!.skills, ["s"]);
    await f.put(
      "workflow.guides.yaml",
      guide({ prepare: { docs: ["../../notes/style.md"] } }),
    );
    await assert.rejects(
      f.runtime.validateDefinition({
        workspace: f.workspace,
        builtinDefinition: "blog",
        guideFile: "workflow.guides.yaml",
      }),
      /normalized/,
    );
  } finally {
    await f.runtime.close();
  }
});

test("built-in definition with a guide skips completed leading steps and guides the first review", async () => {
  const f = await fixture();
  try {
    await writeFile(f.guideFile, defaultGuide);
    await f.put("media/s1.png", "png");
    await f.put("evidence/media-scenes.json", {
      version: 1,
      scenes: [
        {
          id: "s1",
          source: "synthetic",
          preview: "media/s1.png",
          observed: "x",
        },
      ],
    });
    const created = await f.runtime.createForm({
      workspace: f.workspace,
      form: {
        version: 1,
        title: "Synthetic form",
        introduction: "",
        facts: [],
        questions: [{ id: "q1", section: "S", prompt: "Prompt q1" }],
      },
    });
    await f.runtime.saveForm({
      formId: created.formId,
      expectedRevision: created.revision,
      answers: [{ questionId: "q1", status: "answered", text: "a" }],
      submit: true,
    });
    await f.put("article.markup.md", "draft");
    await f.put("story-layout.md", "layout notes");
    await f.put("evidence/story-media-plan.json", {
      version: 1,
      inventory: "evidence/media-scenes.json",
      decisions: [
        {
          sceneId: "s1",
          decision: "use",
          reason: "fits",
          handling: "keep",
          group: "g1",
          role: "opening",
        },
      ],
    });
    const before = await readFile(
      path.join(f.workspace, "article.markup.md"),
      "utf8",
    );
    const preview = await f.runtime.validateDefinition({
      workspace: f.workspace,
      builtinDefinition: "blog",
      guideFile: f.guideFile,
    });
    assert.deepEqual(
      preview.skippable.skipped.map((s) => s.stepId),
      ["prepare", "experience", "draft"],
    );
    assert.equal(preview.skippable.startsAt, "image_review");
    const run = await f.runtime.create({ ...f.input, guideFile: f.guideFile });
    assert.equal(run.stepId, "image_review");
    assert.deepEqual(
      run.history.map((h) => h.outcome),
      ["skipped", "skipped", "skipped"],
    );
    assert.match(run.task!.instruction, /Synthetic local review rule\./);
    assert.deepEqual(run.task!.step!.outputs, [
      "reviews/image-review-4.md",
      "reviews/image-plan-4.md",
    ]);
    assert.equal(
      await readFile(path.join(f.workspace, "article.markup.md"), "utf8"),
      before,
    );
    const context = await f.runtime.context({ runId: run.runId });
    assert.equal(context.definition!.file, "builtin:blog");
    assert.equal(context.guide!.file, f.guideFile);
  } finally {
    await f.runtime.close();
  }
});

test("a step ID that names an Object.prototype member is not treated as guided", () => {
  const step = {
    ...builtinDefinition("blog").definition.steps[0],
    id: "constructor",
  };
  const snapshot = {
    file: "g.yaml",
    sha256: "",
    source: "",
    base: "/",
    steps: {},
  };
  assert.equal(guidedStep(step, snapshot), step);
});

test("create rejects the guide paths that validate-definition rejects", async () => {
  const f = await fixture();
  try {
    await writeFile(f.guideFile, defaultGuide);
    for (const guideFile of [
      `${f.root}/workflows/../workflows/guides.yaml`,
      `${f.root}//workflows/guides.yaml`,
    ]) {
      await assert.rejects(
        f.runtime.validateDefinition({
          workspace: f.workspace,
          builtinDefinition: "blog",
          guideFile,
        }),
      );
      await assert.rejects(f.runtime.create({ ...f.input, guideFile }));
    }
  } finally {
    await f.runtime.close();
  }
});

const twoScenes = {
  version: 1,
  scenes: ["s1", "s2"].map((id) => ({
    id,
    source: "synthetic",
    preview: `media/${id}.png`,
    observed: "x",
  })),
};
const planFor = (sceneIds: string[]) => ({
  version: 1,
  inventory: "evidence/media-scenes.json",
  decisions: sceneIds.map((sceneId) => ({
    sceneId,
    decision: "use",
    reason: "fits",
    handling: "keep",
    group: "g1",
    role: "body",
  })),
});
const syntheticForm = {
  version: 1,
  title: "Synthetic form",
  introduction: "",
  facts: [],
  questions: [{ id: "q1", section: "S", prompt: "Prompt q1" }],
};
type BlogFixture = Awaited<ReturnType<typeof fixture>>;
async function blogMediaAndAnswers(f: BlogFixture) {
  await f.put("media/s1.png", "png-1");
  await f.put("media/s2.png", "png-2");
  await f.put("evidence/media-scenes.json", twoScenes);
  const created = await f.runtime.createForm({
    workspace: f.workspace,
    form: syntheticForm,
  });
  await f.runtime.saveForm({
    formId: created.formId,
    expectedRevision: created.revision,
    answers: [{ questionId: "q1", status: "answered", text: "a" }],
    submit: true,
  });
}
async function workPrepareUntilDraft(f: BlogFixture) {
  let run = await f.runtime.create(f.input);
  assert.equal(run.stepId, "prepare");
  await blogMediaAndAnswers(f);
  await f.put("experience-form.json", syntheticForm);
  run = await f.runtime.submit({
    runId: run.runId,
    taskId: run.task!.taskId,
    outcome: "done",
    summary: "synthetic",
    evidence: run.task!.step!.outputs,
  });
  assert.equal(run.stepId, "draft");
  return run;
}
const submitDraft = (f: BlogFixture, run: WorkflowRun) =>
  f.runtime.submit({
    runId: run.runId,
    taskId: run.task!.taskId,
    outcome: "done",
    summary: "synthetic",
    evidence: run.task!.step!.outputs,
  });

test("a built-in blog draft whose story-media-plan.json misses a scene is rejected", async () => {
  const f = await fixture();
  try {
    const run = await workPrepareUntilDraft(f);
    await f.put("article.markup.md", "draft");
    await f.put("story-layout.md", "layout notes");
    await f.put("evidence/story-media-plan.json", planFor(["s1"]));
    await assert.rejects(submitDraft(f, run), /MEDIA_PLAN_COVERAGE/);
    const after = await f.runtime.get({ runId: run.runId });
    assert.equal(after.stepId, "draft");
    assert.equal(after.task!.taskId, run.task!.taskId);
  } finally {
    await f.runtime.close();
  }
});

test("a built-in blog draft whose plan covers every scene is accepted, with previews tracked", async () => {
  const f = await fixture();
  try {
    const run = await workPrepareUntilDraft(f);
    assert.ok(run.task!.inputHashes["media/s1.png"]);
    assert.ok(run.task!.inputHashes["media/s2.png"]);
    await f.put("article.markup.md", "draft");
    await f.put("story-layout.md", "layout notes");
    await f.put("evidence/story-media-plan.json", planFor(["s1", "s2"]));
    const next = await submitDraft(f, run);
    assert.equal(next.stepId, "image_review");
  } finally {
    await f.runtime.close();
  }
});

test("a built-in blog run that skipped prepare also accepts a covering draft plan", async () => {
  const f = await fixture();
  try {
    await blogMediaAndAnswers(f);
    const run = await f.runtime.create(f.input);
    assert.deepEqual(
      run.history.map((h) => [h.stepId, h.outcome]),
      [
        ["prepare", "skipped"],
        ["experience", "skipped"],
      ],
    );
    assert.equal(run.stepId, "draft");
    await f.put("article.markup.md", "draft");
    await f.put("story-layout.md", "layout notes");
    await f.put("evidence/story-media-plan.json", planFor(["s1", "s2"]));
    const next = await submitDraft(f, run);
    assert.equal(next.stepId, "image_review");
  } finally {
    await f.runtime.close();
  }
});

test("a step leading into a photo-plan step is not recorded when a scene preview cannot be read", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root reads any file");
  const f = await fixture();
  const preview = path.join(f.workspace, "media", "s1.png");
  try {
    const step = (id: string, extra: Record<string, unknown>) => ({
      id,
      title: id,
      kind: "task",
      instruction: "Synthetic step.",
      completion: ["done"],
      ...extra,
    });
    const definitionFile = path.join(f.root, "workflows", "plan.yaml");
    await writeFile(
      definitionFile,
      stringify({
        version: 1,
        id: "plan-flow",
        title: "Plan flow",
        entry: "scenes",
        steps: [
          step("scenes", {
            inputs: ["brief.md"],
            outputs: ["evidence/media-scenes.json"],
            on: { done: "plan" },
          }),
          step("plan", {
            inputs: ["evidence/media-scenes.json"],
            outputs: ["evidence/story-media-plan.json"],
            on: { done: "$complete" },
          }),
        ],
      }),
    );
    const { builtinDefinition: _omit, ...plain } = f.input;
    const run = await f.runtime.create({ ...plain, definitionFile });
    assert.equal(run.stepId, "scenes");
    await f.put("media/s1.png", "png-1");
    await f.put("media/s2.png", "png-2");
    await f.put("evidence/media-scenes.json", twoScenes);
    await chmod(preview, 0o000);
    await assert.rejects(submitDraft(f, run));
    const after = await f.runtime.get({ runId: run.runId });
    assert.equal(after.stepId, "scenes");
    assert.equal(after.task!.taskId, run.task!.taskId);
    await chmod(preview, 0o644);
    const next = await submitDraft(f, run);
    assert.equal(next.stepId, "plan");
    assert.ok(next.task!.inputHashes["media/s1.png"]);
  } finally {
    await chmod(preview, 0o644).catch(() => {});
    await f.runtime.close();
  }
});

test("a built-in blog prepare with an unreadable scene preview is rejected before the input step is skipped", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root reads any file");
  const f = await fixture();
  const preview = path.join(f.workspace, "media", "s2.png");
  try {
    const run = await f.runtime.create(f.input);
    assert.equal(run.stepId, "prepare");
    await blogMediaAndAnswers(f);
    await f.put("experience-form.json", syntheticForm);
    await chmod(preview, 0o000);
    await assert.rejects(submitDraft(f, run));
    const after = await f.runtime.get({ runId: run.runId });
    assert.equal(after.stepId, "prepare");
    assert.equal(after.task!.taskId, run.task!.taskId);
    await chmod(preview, 0o644);
    const next = await submitDraft(f, run);
    assert.equal(next.stepId, "draft");
  } finally {
    await chmod(preview, 0o644).catch(() => {});
    await f.runtime.close();
  }
});

const syntheticSharedBlog = stringify({
  version: 1,
  id: "blog",
  title: "Synthetic shared blog",
  entry: "prepare",
  steps: [
    { id: "prepare", title: "Prepare", kind: "task", instruction: "Synthetic prepare.", outputs: ["notes.md"], completion: ["notes"], on: { done: "draft_review" } },
    { id: "draft_review", title: "Draft review", kind: "review", instruction: "Synthetic review.", outputs: ["reviews/draft-review-{attempt}.md"], completion: ["report"], maxRevisions: 2, on: { pass: "recall", revise: "prepare" } },
    { id: "recall", title: "Recall", kind: "input", instruction: "Synthetic recall.", formFile: "recall-form.json", completion: ["answers"], on: { done: "merge" } },
    { id: "merge", title: "Merge", kind: "task", instruction: "Synthetic merge.", outputs: ["merged.md"], completion: ["merged"], on: { done: "final_review" } },
    { id: "final_review", title: "Final review", kind: "review", instruction: "Synthetic final review.", outputs: ["reviews/final-review-{attempt}.md"], completion: ["report"], maxRevisions: 3, on: { pass: "$complete", revise: "merge" } },
  ],
});

test("built-in blog-v3 is gone: new runs are refused with a pointer to the shared definition", async () => {
  const f = await fixture();
  try {
    for (const call of [
      () => f.runtime.create({ ...f.input, builtinDefinition: "blog-v3" }),
      () => f.runtime.validateDefinition({ workspace: f.workspace, builtinDefinition: "blog-v3" }),
    ])
      await assert.rejects(call(), /is retired: use sharedDefinition/);
    assert.throws(() => builtinDefinition("blog-v3" as never));
  } finally {
    await f.runtime.close();
  }
});

test("sharedDefinition finds workflows/<name>.yaml in the nearest ancestor and its sibling guide", async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      f.runtime.create({ ...f.input, builtinDefinition: undefined, sharedDefinition: "blog" }),
      /SHARED_DEFINITION: no workflows\/blog.yaml/,
    );
    const file = path.join(f.root, "workflows", "blog.yaml");
    const definitionWithAnotherId = syntheticSharedBlog.replace("id: blog", "id: other");
    await writeFile(file, definitionWithAnotherId);
    await assert.rejects(
      f.runtime.validateDefinition({ workspace: f.workspace, sharedDefinition: "blog" }),
      /defines other, not blog/,
    );
    await writeFile(file, syntheticSharedBlog);
    await assert.rejects(
      f.runtime.validateDefinition({ workspace: f.workspace, sharedDefinition: "blog", definitionFile: file }),
      /exactly one/,
    );
    const real = await realpath(file);
    let validated = await f.runtime.validateDefinition({ workspace: f.workspace, sharedDefinition: "blog" });
    assert.equal(await realpath(validated.file), real);
    assert.equal(validated.guide, undefined);
    await writeFile(
      path.join(f.root, "workflows", "blog.guides.yaml"),
      guide({ prepare: { instruction: "Synthetic local blog rule." } }, { definition: "blog" }),
    );
    validated = await f.runtime.validateDefinition({ workspace: f.workspace, sharedDefinition: "blog" });
    assert.ok(validated.guide?.file.endsWith("blog.guides.yaml"));
    const run = await f.runtime.create({ ...f.input, builtinDefinition: undefined, sharedDefinition: "blog" });
    assert.equal(await realpath(run.definitionFile!), real);
    assert.equal(run.definition!.file, run.definitionFile);
    assert.equal(run.definition!.definition.id, "blog");
    assert.equal(run.builtinDefinition, undefined);
    assert.ok(run.guideFile?.endsWith("blog.guides.yaml"));
    assert.match(run.task!.instruction, /Synthetic local blog rule\./);
  } finally {
    await f.runtime.close();
  }
});

test("a review before the input step may revise back, and each review spends its own budget", async () => {
  const f = await fixture();
  try {
    await writeFile(path.join(f.root, "workflows", "blog.yaml"), syntheticSharedBlog);
    const submit = (run: WorkflowRun, outcome: "done" | "pass" | "revise") =>
      f.runtime.submit({
        runId: run.runId,
        taskId: run.task!.taskId,
        outcome,
        summary: "synthetic",
        evidence: run.task!.step!.outputs,
      });
    const report = async (run: WorkflowRun, text: string) => {
      for (const out of run.task!.step!.outputs) await f.put(out, text);
    };
    let run: WorkflowRun = await f.runtime.create({
      ...f.input,
      builtinDefinition: undefined,
      sharedDefinition: "blog",
      maxRevisions: 1,
      skipCompleted: false,
    });
    await f.put("notes.md", "notes");
    run = await submit(run, "done");
    assert.equal(run.stepId, "draft_review");
    await report(run, "fix the draft");
    run = await submit(run, "revise");
    assert.equal(run.stepId, "prepare", "the form is not open yet, so the draft may go back");
    run = await submit(run, "done");
    await report(run, "draft ok");
    await f.put("recall-form.json", syntheticForm);
    run = await submit(run, "pass");
    assert.equal(run.stepId, "recall");
    run = await f.runtime.saveExperience({
      runId: run.runId,
      taskId: run.task!.taskId,
      expectedRevision: run.experience!.revision,
      answers: [{ questionId: "q1", status: "answered", text: "what I remember" }],
      submit: true,
    });
    run = await f.runtime.get({ runId: run.runId });
    assert.equal(run.stepId, "merge");
    await f.put("merged.md", "merged");
    const roundsWithinFinalReviewBudget = [1, 2, 3];
    for (const round of roundsWithinFinalReviewBudget) {
      run = await submit(run, "done");
      assert.equal(run.stepId, "final_review");
      await report(run, `cut ${round}`);
      run = await submit(run, "revise");
      assert.equal(run.stepId, "merge");
      assert.equal(run.status, "waiting");
    }
    run = await submit(run, "done");
    await report(run, "cut 4");
    run = await submit(run, "revise");
    assert.equal(run.status, "blocked");
    assert.match(run.blockedReason ?? "", /final_review 단계의 수정 루프 한도\(3회\)/);
    assert.equal(run.history.filter((h) => h.stepId === "recall").length, 1, "no revision reopened the form");
    const next = await f.runtime.create({ ...f.input, builtinDefinition: undefined, sharedDefinition: "blog" });
    assert.equal(next.stepId, "draft_review");
    assert.deepEqual(next.history.map((h) => [h.stepId, h.outcome]), [["prepare", "skipped"]], "finished tasks are skipped, reviews never");
  } finally {
    await f.runtime.close();
  }
});
