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
import { WorkflowRuntime } from "../../src/app/workflow/runtime";
import { builtinDefinition } from "../../src/app/workflow/definition";
import type { WorkflowRun } from "../../src/shared/workflow";
import { guidedStep } from "../../src/shared/workflow-guide";

// Synthetic fixtures only: <root>/workflows/guides.yaml, <root>/notes/*.md and a
// workspace at <root>/research/post. No real content, paths or skill names.
const DOC_TEXT = "synthetic-guide-body-that-must-not-be-stored";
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
  await writeFile(path.join(root, "notes", "style.md"), DOC_TEXT);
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
    // Review outputs are per attempt so a revise loop can write fresh reports.
    for (const step of snapshot.definition.steps.filter(
      (s) => s.kind === "review",
    ))
      assert.ok(
        step.outputs.every((o) => o.includes("{attempt}")),
        step.id,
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
    // Without a guide the task carries the built-in contract unchanged.
    assert.equal(
      run.task!.instruction,
      snapshot.definition.steps[0].instruction,
    );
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
      createHash("sha256").update(DOC_TEXT).digest("hex"),
    );
    // Draft is reached by working prepare and answering the form.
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
    await f.put("experience-form.json", {
      version: 1,
      title: "Synthetic form",
      introduction: "",
      facts: [],
      questions: [{ id: "q1", section: "S", prompt: "Prompt q1" }],
    });
    let run: WorkflowRun = await f.runtime.create({
      ...f.input,
      guideFile: f.guideFile,
      skipCompleted: false,
    });
    assert.equal(run.stepId, "prepare");
    // Steps without a guide entry keep the built-in instruction.
    assert.ok(!run.task!.instruction.includes("로컬 가이드"));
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
    // Flow is unchanged by the guide.
    assert.deepEqual(run.task!.step!.outputs, builtin.outputs);
    assert.deepEqual(run.task!.step!.on, builtin.on);
    // The guide snapshot is frozen; document bodies are never stored.
    assert.equal(run.guide!.file, f.guideFile);
    assert.ok(!JSON.stringify(run).includes(DOC_TEXT));
    await writeFile(f.guideFile, guide({ draft: { instruction: "Changed" } }));
    const again = await f.runtime.get({ runId: run.runId });
    assert.match(again.guide!.source, /Synthetic local drafting rule/);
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
    // A link inside the base that points outside is rejected by its real path.
    const outside = await mkdtemp(path.join(tmpdir(), "workflow-guide-out-"));
    await writeFile(path.join(outside, "secret.md"), "outside");
    await symlink(
      path.join(outside, "secret.md"),
      path.join(f.root, "notes", "link.md"),
    );
    await check(
      guide({ draft: { docs: ["notes/link.md"] } }),
      /escapes workspace/,
    );
    // The guide file itself follows the shared definition boundary.
    await writeFile(path.join(outside, "g.yaml"), guide({}));
    await check(
      guide({}),
      /GUIDE: use a YAML file/,
      path.join(outside, "g.yaml"),
    );
    await mkdir(path.join(f.root, "other"));
    await writeFile(path.join(f.root, "other", "g.yaml"), guide({}));
    await check(
      guide({}),
      /GUIDE: use a YAML file/,
      path.join(f.root, "other", "g.yaml"),
    );
    // YAML aliases/duplicate keys are rejected like in definitions.
    await check(
      "version: 1\nsteps:\n  draft: {}\n  draft: {}\n",
      /Invalid guide YAML/,
    );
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

// Draft submissions in a built-in blog run validate the photo plan like the
// built-in (legacy) draft stage and like skipping do.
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
/** Work prepare (not skipped); the covered form then skips the input step. */
async function blogRunAtDraft(f: BlogFixture) {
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
    const run = await blogRunAtDraft(f);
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
    const run = await blogRunAtDraft(f);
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

// Blog v3: the full blog pipeline on a long draft, with only experience and content
// corrections moved after it: long draft → image/text review → layout → recall form →
// union merge ↔ prune → final image/text review → final layout → visual review.
test("the built-in blog-v3 run reviews and lays out the long draft before recall, then runs the finishing steps again", async () => {
  const f = await fixture();
  try {
    const snapshot = builtinDefinition("blog-v3");
    assert.deepEqual(
      snapshot.definition.steps.map((s) => [s.id, s.kind, s.on]),
      [
        ["prepare", "task", { done: "long_draft" }],
        ["long_draft", "task", { done: "image_review" }],
        ["image_review", "review", { pass: "text_review", revise: "long_draft" }],
        ["text_review", "review", { pass: "layout", revise: "long_draft" }],
        ["layout", "task", { done: "recall_prep" }],
        ["recall_prep", "task", { done: "recall" }],
        ["recall", "input", { done: "merge" }],
        ["merge", "task", { done: "prune" }],
        ["prune", "review", { pass: "final_image_review", revise: "merge" }],
        ["final_image_review", "review", { pass: "final_text_review", revise: "merge" }],
        ["final_text_review", "review", { pass: "final_layout", revise: "merge" }],
        ["final_layout", "task", { done: "visual_review" }],
        ["visual_review", "review", { pass: "$complete", revise: "final_layout" }],
      ],
    );
    for (const step of snapshot.definition.steps.filter((s) => s.kind === "review"))
      assert.ok(step.outputs.every((o) => o.includes("{attempt}")), step.id);
    // Six reviews each carry their own revise budget instead of sharing the run-wide one.
    assert.deepEqual(
      snapshot.definition.steps.filter((s) => s.kind === "review").map((s) => [s.id, s.maxRevisions]),
      [["image_review", 3], ["text_review", 3], ["prune", 6], ["final_image_review", 3], ["final_text_review", 3], ["visual_review", 4]],
    );
    // v3 reuses the blog review and layout contracts word for word.
    const blog = builtinDefinition("blog").definition.steps;
    const v3 = snapshot.definition.steps;
    const instruction = (steps: typeof v3, id: string) => steps.find((s) => s.id === id)!.instruction;
    // The shared part of each blog step: everything before its step-specific tail.
    const shared = (id: string, tail?: string) => {
      const text = instruction(blog, id);
      return tail ? text.slice(0, text.indexOf(tail)).trimEnd() : text;
    };
    for (const [from, tail, targets] of [
      ["image_review", "공개용 사본은 layout에서", ["image_review", "final_image_review"]],
      ["text_review", undefined, ["text_review", "final_text_review"]],
      ["layout", undefined, ["layout", "final_layout"]],
      ["visual_review", "대상 파일은 고치지 않는다", ["visual_review"]],
    ] as const) {
      const part = shared(from, tail);
      assert.ok(part.length > 100, from);
      for (const to of targets) assert.ok(instruction(v3, to).includes(part), `${from} → ${to}`);
    }
    assert.match(instruction(v3, "visual_review"), /360~430px/);
    const submit = (run: WorkflowRun, outcome: "done" | "pass" | "revise") =>
      f.runtime.submit({
        runId: run.runId,
        taskId: run.task!.taskId,
        outcome,
        summary: "synthetic",
        evidence: run.task!.step!.outputs,
      });
    const report = async (run: WorkflowRun) => {
      for (const file of run.task!.step!.outputs) await f.put(file, `${run.stepId} report`);
    };
    let run: WorkflowRun = await f.runtime.create({
      ...f.input,
      builtinDefinition: "blog-v3",
      skipCompleted: false,
      maxRevisions: 5,
    });
    assert.equal(run.definition!.file, "builtin:blog-v3");
    assert.equal(run.stepId, "prepare");
    // Prepare asks nothing: the only output is the scene list.
    assert.deepEqual(run.task!.step!.outputs, ["evidence/media-scenes.json"]);
    await f.put("media/s1.png", "png-1");
    await f.put("media/s2.png", "png-2");
    await f.put("evidence/media-scenes.json", twoScenes);
    run = await submit(run, "done");
    assert.equal(run.stepId, "long_draft");
    // The long draft is the article itself, with every scene decided.
    assert.deepEqual(run.task!.step!.outputs, ["article.markup.md", "story-layout.md", "evidence/story-media-plan.json"]);
    await f.put("article.markup.md", "long draft [추정]");
    await f.put("story-layout.md", "layout notes");
    await f.put("evidence/story-media-plan.json", planFor(["s1"]));
    await assert.rejects(submit(run, "done"), /MEDIA_PLAN_COVERAGE/);
    await f.put("evidence/story-media-plan.json", planFor(["s1", "s2"]));
    run = await submit(run, "done");
    assert.equal(run.stepId, "image_review");
    await report(run);
    run = await submit(run, "pass");
    assert.equal(run.stepId, "text_review");
    // Style and emphasis findings go back to the long draft, before any form exists.
    await report(run);
    run = await submit(run, "revise");
    assert.equal(run.stepId, "long_draft");
    await f.put("article.markup.md", "polished long draft [추정]");
    run = await submit(run, "done");
    assert.equal(run.stepId, "image_review");
    await report(run);
    run = await submit(run, "pass");
    await report(run);
    run = await submit(run, "pass");
    assert.equal(run.stepId, "layout");
    await mkdir(path.join(f.workspace, "publishing"));
    await report(run);
    run = await submit(run, "done");
    assert.equal(run.stepId, "recall_prep");
    assert.deepEqual(run.task!.step!.outputs, ["drafts/long.markup.md", "recall-form.json"]);
    await mkdir(path.join(f.workspace, "drafts"));
    await f.put("drafts/long.markup.md", "polished long draft [추정]");
    await f.put("recall-form.json", {
      ...syntheticForm,
      questions: [
        { id: "sec-1", section: "S1", prompt: "Remember", help: "polished long draft [추정]", required: false, images: [{ path: "media/s1.png", caption: "s1" }] },
      ],
    });
    run = await submit(run, "done");
    assert.equal(run.stepId, "recall");
    run = await f.runtime.saveExperience({
      runId: run.runId,
      taskId: run.task!.taskId,
      expectedRevision: run.experience!.revision,
      answers: [{ questionId: "sec-1", status: "answered", text: "what I remember" }],
      submit: true,
    });
    run = await f.runtime.get({ runId: run.runId });
    assert.equal(run.stepId, "merge");
    await f.put("article.markup.md", "merged");
    await f.put("reviews/merge-log.md", "merge log");
    run = await submit(run, "done");
    assert.equal(run.stepId, "prune");
    // Each prune pass writes a fresh report ({attempt} is the run's record sequence).
    const firstPrune = run.task!.step!.outputs[0];
    assert.match(firstPrune, /^reviews\/prune-\d+\.md$/);
    await f.put(firstPrune, "cut these branches");
    run = await submit(run, "revise");
    assert.equal(run.stepId, "merge");
    run = await submit(run, "done");
    assert.equal(run.stepId, "prune");
    const secondPrune = run.task!.step!.outputs[0];
    assert.notEqual(secondPrune, firstPrune);
    await f.put(secondPrune, "only the trunk is left");
    run = await submit(run, "pass");
    // The merged text and photos get the image and text reviews again.
    assert.equal(run.stepId, "final_image_review");
    assert.match(run.task!.step!.outputs[0], /^reviews\/final-image-review-\d+\.md$/);
    await report(run);
    run = await submit(run, "pass");
    assert.equal(run.stepId, "final_text_review");
    await report(run);
    run = await submit(run, "revise");
    assert.equal(run.stepId, "merge");
    await f.put("article.markup.md", "merged and restyled");
    run = await submit(run, "done");
    assert.equal(run.stepId, "prune");
    await report(run);
    run = await submit(run, "pass");
    await report(run);
    run = await submit(run, "pass");
    await report(run);
    run = await submit(run, "pass");
    assert.equal(run.stepId, "final_layout");
    await report(run);
    run = await submit(run, "done");
    assert.equal(run.stepId, "visual_review");
    await report(run);
    run = await submit(run, "revise");
    assert.equal(run.stepId, "final_layout");
    run = await submit(run, "done");
    await report(run);
    run = await submit(run, "pass");
    assert.equal(run.status, "ready");
    // The form was opened once: no revision reached recall again.
    assert.equal(run.history.filter((h) => h.stepId === "recall").length, 1);
  } finally {
    await f.runtime.close();
  }
});

// Blog v3: each review carries its own revision budget, so the run-wide maxRevisions does not
// cap the prune loop, and a new run re-runs the reviews even when earlier outputs validate.
test("a blog-v3 prune loop spends its own revision budget and a new run starts at the first review", async () => {
  const f = await fixture();
  try {
    const submit = (run: WorkflowRun, outcome: "done" | "pass" | "revise") =>
      f.runtime.submit({
        runId: run.runId,
        taskId: run.task!.taskId,
        outcome,
        summary: "synthetic",
        evidence: run.task!.step!.outputs,
      });
    await f.put("media/s1.png", "png-1");
    await f.put("media/s2.png", "png-2");
    await f.put("evidence/media-scenes.json", twoScenes);
    let run: WorkflowRun = await f.runtime.create({
      ...f.input,
      builtinDefinition: "blog-v3",
      maxRevisions: 2,
      skipCompleted: false,
    });
    run = await submit(run, "done");
    assert.equal(run.stepId, "long_draft");
    await f.put("article.markup.md", "long draft [추정]");
    await f.put("story-layout.md", "layout notes");
    await f.put("evidence/story-media-plan.json", planFor(["s1", "s2"]));
    run = await submit(run, "done");
    assert.equal(run.stepId, "image_review");
    await mkdir(path.join(f.workspace, "reviews"), { recursive: true });
    for (const file of run.task!.step!.outputs) await f.put(file, "image review");
    run = await submit(run, "pass");
    assert.equal(run.stepId, "text_review");
    for (const file of run.task!.step!.outputs) await f.put(file, "text review");
    run = await submit(run, "pass");
    assert.equal(run.stepId, "layout");
    await mkdir(path.join(f.workspace, "publishing"));
    for (const file of run.task!.step!.outputs) await f.put(file, "<html></html>");
    run = await submit(run, "done");
    assert.equal(run.stepId, "recall_prep");
    await mkdir(path.join(f.workspace, "drafts"));
    await f.put("drafts/long.markup.md", "long draft [추정]");
    await f.put("recall-form.json", {
      ...syntheticForm,
      questions: [
        { id: "sec-1", section: "S1", prompt: "Remember", help: "long draft", required: false, images: [{ path: "media/s1.png", caption: "s1" }] },
      ],
    });
    run = await submit(run, "done");
    assert.equal(run.stepId, "recall");
    run = await f.runtime.saveExperience({
      runId: run.runId,
      taskId: run.task!.taskId,
      expectedRevision: run.experience!.revision,
      answers: [{ questionId: "sec-1", status: "answered", text: "what I remember" }],
      submit: true,
    });
    run = await f.runtime.get({ runId: run.runId });
    assert.equal(run.stepId, "merge");
    await f.put("article.markup.md", "merged");
    await f.put("story-layout.md", "layout notes");
    await f.put("reviews/merge-log.md", "merge log");
    // prune declares maxRevisions: 6, so six reverses are accepted although the run allows 2.
    for (const round of [1, 2, 3, 4, 5, 6]) {
      run = await submit(run, "done");
      assert.equal(run.stepId, "prune");
      await f.put(run.task!.step!.outputs[0], `cut these branches ${round}`);
      run = await submit(run, "revise");
      assert.equal(run.stepId, "merge");
      assert.equal(run.revisions, round);
      assert.equal(run.status, "waiting");
    }
    // The seventh reverse spends the step's own budget, not the run's.
    run = await submit(run, "done");
    assert.equal(run.stepId, "prune");
    await f.put(run.task!.step!.outputs[0], "cut these branches 7");
    run = await submit(run, "revise");
    assert.equal(run.status, "blocked");
    assert.equal(run.revisions, 7);
    assert.match(run.blockedReason ?? "", /prune 단계의 수정 루프 한도\(6회\)/);
    // A new run skips the task steps whose outputs validate but never a review, so it stops at
    // image_review rather than continuing at merge or prune.
    const next: WorkflowRun = await f.runtime.create({ ...f.input, builtinDefinition: "blog-v3" });
    assert.equal(next.stepId, "image_review");
    assert.equal(next.revisions, 0);
    assert.deepEqual(
      next.history.map((record) => [record.stepId, record.outcome]),
      [["prepare", "skipped"], ["long_draft", "skipped"]],
    );
  } finally {
    await f.runtime.close();
  }
});
