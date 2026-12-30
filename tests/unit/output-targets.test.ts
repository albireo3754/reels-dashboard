import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import type { Project } from "../../src/domain/content/project";
import { finishedBlogProjects, outputChannelOfRun, outputChannels } from "../../src/domain/content/project-progress";
import { recallRunsByProject } from "../../src/domain/content/recall-runs";
import { finishedBlogRuns } from "../../src/domain/planning/weekly-goals";
import { channelOfTarget, outputTargetIds, resolveRunTarget, targetOfChannel } from "../../src/domain/workflow/output-targets";
import type { WorkflowRun } from "../../src/domain/workflow/workflow";
import { workflowDefinitionSchema } from "../../src/domain/workflow/workflow-definition";
import { scanBlogProjects } from "../../src/backend/blog/blog-projects";
import { closeProfileStores, profileStore, storeFileOf, UnifiedStore } from "../../src/backend/storage/unified-store";
import { builtinDefinition } from "../../src/backend/workflow/definition";
import { ProjectRegistry } from "../../src/backend/workflow/project-registry";
import { WorkflowRuntime } from "../../src/backend/workflow/runtime";

const card = (id: string, extra: Partial<Project> = {}): Project => ({
  id, title: `Synthetic ${id}`, date: "2026-12-01", stage: "idea", nextAction: "", publicURL: "", shared: false, ...extra,
});
const definition = (id: string, target?: string) => ({
  version: 1, id, title: "Synthetic", ...(target ? { target } : {}), entry: "write", maxTransitions: 5,
  steps: [{ id: "write", title: "Write", kind: "task", instruction: "Write", inputs: ["brief.md"], outputs: ["draft.md"], completion: ["Written"], on: { done: "$complete" } }],
});

async function profileWithCards(...cards: Project[]) {
  const root = await mkdtemp(path.join(tmpdir(), "reels-targets-"));
  const profile = path.join(root, "profile"), workspace = path.join(root, "work");
  await mkdir(profile);
  await mkdir(workspace);
  await writeFile(path.join(workspace, "brief.md"), "Synthetic\n");
  const created = UnifiedStore.open(storeFileOf(profile), { create: true });
  created.transaction(() => created.writeDashboard({ schemaVersion: 1, updatedAt: "2026-12-01T00:00:00.000Z", projects: cards }));
  created.close();
  const open = () => WorkflowRuntime.open(path.join(root, "workflows"), { projects: new ProjectRegistry(profile) });
  const input = async (id: string, target?: string) => {
    await writeFile(path.join(workspace, `${id}.yaml`), stringify(definition(id, target)));
    return { title: id, workspace, instructions: "Synthetic", trackedFiles: ["brief.md"], definitionFile: `${id}.yaml`, projectId: cards[0].id };
  };
  const close = async () => {
    closeProfileStores();
    await rm(root, { recursive: true, force: true });
  };
  return { profile, open, input, close };
}

test("every output channel has exactly one target", () => {
  assert.deepEqual(outputTargetIds.map(channelOfTarget).sort(), [...outputChannels].sort());
  for (const target of outputTargetIds) assert.equal(targetOfChannel(channelOfTarget(target)), target);
});

test("a run's target comes from the request or the definition, and they must agree", () => {
  assert.equal(resolveRunTarget("firyoon-youtube", { id: "notes" }), "firyoon-youtube");
  assert.equal(resolveRunTarget(undefined, { id: "notes", target: "rosy-clip" }), "rosy-clip");
  assert.equal(resolveRunTarget("rosy-clip", { id: "notes", target: "rosy-clip" }), "rosy-clip");
  assert.throws(() => resolveRunTarget("rosy-blog", { id: "notes", target: "rosy-clip" }), /TARGET_MISMATCH/);
  for (const id of ["blog", "blog-v3"]) assert.equal(resolveRunTarget(undefined, { id }), "rosy-blog");
  assert.equal(resolveRunTarget("rosy-clip", { id: "blog" }), "rosy-clip");
  assert.equal(resolveRunTarget(undefined, { id: "firyoon-episode-blog-delivery" }), undefined);
  assert.equal(resolveRunTarget(undefined, undefined), undefined);
});

test("a definition may name a known target only", () => {
  assert.equal(workflowDefinitionSchema.parse(definition("notes", "firyoon-youtube")).target, "firyoon-youtube");
  assert.equal(workflowDefinitionSchema.parse(definition("notes")).target, undefined);
  for (const unknown of ["blog", "firyoon-blog"]) assert.equal(workflowDefinitionSchema.safeParse(definition("notes", unknown)).success, false);
  assert.equal(builtinDefinition("blog").definition.target, "rosy-blog");
});

test("one source card collects several targets, and only its blog run reaches the blog tab", async () => {
  const f = await profileWithCards(card("source"));
  const runtime = await f.open();
  try {
    await assert.rejects(runtime.create(await f.input("unlabelled")), /TARGET_REQUIRED/);
    const store = profileStore(f.profile)!;
    assert.deepEqual([store.outputs().length, store.runs().length], [0, 0]);

    const video = await runtime.create(await f.input("episode", "firyoon-youtube"));
    assert.deepEqual(store.outputs("source").map((o) => o.channel), ["youtube"]);
    assert.deepEqual((await scanBlogProjects(f.profile)).pending, [], "a YouTube run is not a blog project");

    const post = await runtime.create({ ...(await f.input("post")), target: "rosy-blog" });
    assert.deepEqual(store.outputs("source").map((o) => o.channel), ["blog", "youtube"]);
    await runtime.submit({ runId: video.runId, taskId: video.task!.taskId, outcome: "blocked", summary: "later", evidence: [] });
    const [row] = (await scanBlogProjects(f.profile)).pending;
    assert.equal(row.progress?.runId, post.runId, "the newer YouTube run is not the post's progress");
  } finally {
    await runtime.close();
    await f.close();
  }
});

test("a server without a profile needs no target but still refuses contradictory ones", async () => {
  const f = await profileWithCards(card("source"));
  const runtime = await WorkflowRuntime.open(path.join(f.profile, "standalone"));
  try {
    assert.equal((await runtime.create(await f.input("notes"))).target, undefined);
    await assert.rejects(runtime.create({ ...(await f.input("clip", "rosy-clip")), target: "rosy-blog" }), /TARGET_MISMATCH/);
  } finally {
    await runtime.close();
    await f.close();
  }
});

test("relabelling a run moves the card to the new target and the runtime follows, also after a restart", async () => {
  const f = await profileWithCards(card("source"));
  let runtime = await f.open();
  try {
    const { runId } = await runtime.create({ ...(await f.input("episode")), target: "rosy-blog" });
    const store = profileStore(f.profile)!;
    assert.deepEqual([...store.blogProjectIds()], ["source"]);
    const { previous, previousKept } = store.relabelRun(runId, "youtube");
    assert.deepEqual([previous, previousKept], ["blog", []]);
    assert.deepEqual([...store.blogProjectIds()], []);
    await runtime.restart({ runId });
    await runtime.close();
    runtime = await f.open();
    assert.equal(store.run(runId)!.channel, "youtube");
    assert.equal((await runtime.get({ runId })).target, "firyoon-youtube");
    assert.equal((await runtime.context({ runId })).target, "firyoon-youtube");
    assert.equal((await runtime.list())[0].target, "firyoon-youtube");
    assert.deepEqual(store.relabelRun(runId, "youtube").previousKept, [], "again changes nothing");
  } finally {
    await runtime.close();
    await f.close();
  }
});

test("relabelling says what still keeps the old target", async () => {
  const f = await profileWithCards(card("source", { publications: [{ channel: "blog", status: "planned", url: "" }] }));
  const runtime = await f.open();
  try {
    const input = { ...(await f.input("post")), target: "rosy-blog" };
    const first = await runtime.create(input), second = await runtime.create(input);
    const store = profileStore(f.profile)!;
    store.registerOutput("source", "blog");
    assert.deepEqual(store.relabelRun(first.runId, "youtube").previousKept, ["publication", "registered", "other-runs"]);
    assert.deepEqual(store.relabelRun(second.runId, "youtube").previousKept, ["publication", "registered"]);
    assert.throws(() => store.relabelRun("none", "blog"), /RUN_NOT_FOUND/);
    store.transaction(() => store.writeDashboard({ ...store.dashboard(), projects: [] }));
    assert.throws(() => store.relabelRun(first.runId, "blog"), /RUN_UNLINKED/);
  } finally {
    await runtime.close();
    await f.close();
  }
});

test("runs from before targets read as the blog, and other targets are never finished or recalled blog posts", () => {
  assert.equal(outputChannelOfRun({}), "blog");
  const listed = (projectId: string, target?: string) => ({ projectId, target, status: "ready", definition: { definition: { id: "blog" } } });
  assert.deepEqual([...finishedBlogRuns({ runs: [listed("old"), listed("post", "rosy-blog"), listed("video", "firyoon-youtube")] })], ["old", "post"]);
  assert.equal(finishedBlogProjects([]).size, 0);
  const recall = (runId: string, target?: string) => ({
    runId, projectId: runId, target, status: "waiting",
    task: { step: { id: "recall", kind: "task", inputs: ["drafts/long.markup.md"], outputs: ["context/recall-submitted.md"] } },
  }) as unknown as WorkflowRun;
  assert.deepEqual(recallRunsByProject([recall("old"), recall("post", "rosy-blog"), recall("video", "firyoon-youtube")]).map((r) => r.runId), ["old", "post"]);
});
