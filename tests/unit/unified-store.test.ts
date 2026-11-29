import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Dashboard, Project } from "../../src/shared/contracts";
import { LocalStore } from "../../src/shared/lib/storage";
import { closeProfileStores, profileStore, storeFileOf, UnifiedStore } from "../../src/shared/lib/store/unified-store";
import { sqlite } from "../../src/shared/lib/store/sqlite";
import { projectProgress, runFactsOf } from "../../src/shared/project-progress";
import type { WorkflowRun } from "../../src/shared/workflow";
import { WorkflowRuntime } from "../../src/app/workflow/runtime";
import { ProjectRegistry } from "../../src/app/workflow/project-registry";
import { migrateStore, MigrationRefused, type MigrationReport } from "../../src/app/cli/store-migrate";
import { scanBlogProjects } from "../../src/desktop/blog-projects";

const card = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  title: `Synthetic ${id}`,
  date: "2026-11-01",
  stage: "idea",
  nextAction: "첫 단계",
  publicURL: "",
  shared: false,
  ...extra,
});

async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile()) continue;
    const info = await stat(file);
    out[path.relative(dir, file)] = `${info.mtimeMs}:${createHash("sha256").update(await readFile(file)).digest("hex")}`;
  }
  return out;
}

/**
 * A synthetic profile before migration: four cards, legacy JSON files, and a workflow folder
 * with real runs written by the runtime (without a profile, as before the store existed).
 */
async function legacyProfile() {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const profile = path.join(root, "profile");
  const workflows = path.join(root, "workflows");
  // Cards link their files through a symlinked folder while the runtime stores real paths,
  // as on macOS (/var → /private/var); owner inference must still match them.
  await mkdir(path.join(root, "real"));
  await symlink(path.join(root, "real"), path.join(root, "alias"));
  const recallFolder = path.join(root, "alias", "recall-post");
  const markupFolder = path.join(root, "alias", "markup-post");
  const other = path.join(root, "unrelated");
  for (const dir of [profile, recallFolder, markupFolder, path.join(markupFolder, "media"), other]) await mkdir(dir, { recursive: true });
  for (const dir of [recallFolder, other]) await writeFile(path.join(dir, "source.md"), "Synthetic facts\n");
  const manuscript = path.join(markupFolder, "post.md");
  await writeFile(manuscript, "---\nmarkup: 1\ntitle: Synthetic markup\nmedia: media\n---\n\n본문\n");
  const dashboard: Dashboard = {
    schemaVersion: 1,
    updatedAt: "2026-11-20T00:00:00.000Z",
    projects: [
      card("card-blog", { publications: [{ channel: "instagram", status: "published", url: "", publishedAt: "2026-11-02" }, { channel: "blog", status: "planned", url: "" }] }),
      card("card-markup", { resources: [{ role: "document", path: manuscript, label: "원고" }] }),
      card("card-recall", { resources: [{ role: "folder", path: recallFolder, label: "작업 폴더" }], publications: [] }),
      card("card-plain"),
    ],
  };
  await writeFile(path.join(profile, "dashboard.json"), JSON.stringify(dashboard, null, 2) + "\n");
  await writeFile(path.join(profile, "blog-results.json"), JSON.stringify([{ id: "ref-1", directory: "/synthetic/reference" }]));
  await writeFile(path.join(profile, "blog-projects.json"), JSON.stringify({ version: 1, projects: [{ id: "card-markup" }, { id: "gone" }] }));

  const runtime = await WorkflowRuntime.open(workflows);
  const base = { instructions: "Synthetic instructions", trackedFiles: ["source.md"], maxRevisions: 1 };
  const runs: Record<string, string> = {};
  try {
    runs.named = (await runtime.create({ ...base, title: "named", workspace: recallFolder, projectId: "card-blog" })).runId;
    runs.inferred = (await runtime.create({ ...base, title: "inferred", workspace: recallFolder })).runId;
    runs.ghost = (await runtime.create({ ...base, title: "ghost", workspace: other, projectId: "ghost" })).runId;
    runs.orphan = (await runtime.create({ ...base, title: "orphan", workspace: other })).runId;
  } finally {
    await runtime.close();
  }
  const db = new (sqlite().DatabaseSync)(path.join(workflows, "runs.sqlite"));
  db.prepare("INSERT INTO experience_records(run_id,data) VALUES(?,?)").run(
    "form-ghost",
    JSON.stringify({ formId: "form-ghost", projectId: "ghost-card", revision: 1 }),
  );
  db.close();
  return { root, profile, workflows, dashboard, runs, recallFolder, markupFolder };
}

const migrate = (f: { profile: string; workflows: string }, mode: "dry-run" | "apply" | "verify", links?: Record<string, string>) =>
  migrateStore({ mode, profile: f.profile, workflowRoot: f.workflows, links, now: () => new Date("2026-11-29T00:00:00Z") });

test("store keeps cards, their order and publications exactly; outputs follow publications and runs", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const store = UnifiedStore.open(path.join(root, "reels.sqlite"), { create: true });
  try {
    const dashboard: Dashboard = {
      schemaVersion: 1,
      updatedAt: "2026-11-20T00:00:00.000Z",
      projects: [
        card("b", { publications: [{ channel: "instagram", status: "planned", url: "" }, { channel: "blog", status: "draft", url: "" }] }),
        card("a", { publications: [] }),
        card("c", { priority: 2, kind: "operation" }),
      ],
    };
    const written = store.transaction(() => store.writeDashboard(dashboard));
    assert.notEqual(written.updatedAt, dashboard.updatedAt);
    assert.deepEqual(store.dashboard(), { ...dashboard, updatedAt: written.updatedAt });
    assert.equal("publications" in store.dashboard().projects[2], false);
    assert.deepEqual(store.outputs("b").map((o) => o.channel), ["blog", "instagram"]);
    assert.deepEqual([...store.blogProjectIds()], ["b"]);
    assert.throws(() => store.transaction(() => store.writeDashboard(dashboard, "1999-01-01T00:00:00.000Z")), /STALE_DASHBOARD/);

    // A blog run keeps the blog output after the blog posting record is dropped.
    const run = { ...runFactsOf(syntheticRun("run-1")) };
    store.recordRun(run, { projectId: "b", channel: "blog" });
    const next = structuredClone(store.dashboard());
    next.projects[0].publications = [{ channel: "instagram", status: "planned", url: "" }];
    store.transaction(() => store.writeDashboard(next));
    assert.deepEqual(store.outputs("b").map((o) => [o.channel, o.publication?.status ?? null]), [["blog", null], ["instagram", "planned"]]);
    // Without a run, a dropped publication takes its output with it.
    next.projects[0].publications = [];
    store.transaction(() => store.writeDashboard(next));
    assert.deepEqual(store.outputs("b").map((o) => o.channel), ["blog"]);
    // Deleting the card unlinks its runs instead of failing or deleting them.
    store.transaction(() => store.writeDashboard({ ...next, projects: next.projects.slice(1) }));
    assert.equal(store.run("run-1")?.projectId, null);
    assert.equal(store.run("run-1")?.channel, null);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

/** A blog-v3-like run waiting at its recall input step. */
function syntheticRun(runId: string, stepId = "recall"): WorkflowRun {
  const steps = [
    { id: "long_draft", title: "긴 초안", kind: "task" },
    { id: "recall", title: "기억 되살리기", kind: "input", formFile: "recall-form.json" },
  ];
  const step = steps.find((s) => s.id === stepId)!;
  return {
    runId,
    title: "Synthetic recall post",
    builtinDefinition: "blog-v3",
    definition: { file: "builtin:blog-v3", sha256: "0", source: "", definition: { title: "블로그 v3 · 긴 초안 전 공정", entry: "long_draft", steps } } as never,
    stepId,
    workspace: "/synthetic/workspace",
    instructions: "x",
    trackedFiles: ["source.md"],
    maxRevisions: 2,
    revisions: 0,
    sequence: 3,
    stage: step.kind === "input" ? "experience" : "prepare",
    status: "waiting",
    history: [{ stage: "prepare", taskId: `${runId}:1`, outcome: "done", summary: "긴 초안 완료", evidence: {}, at: "2026-11-25T00:00:00.000Z" }],
    textApproval: {},
    layoutFiles: [],
    task: { taskId: `${runId}:3`, stage: step.kind === "input" ? "experience" : "prepare", step: step as never, instruction: "", inputHashes: {} },
    checkpoint: "",
  };
}

test("a run waiting at recall shows on its card, and the card itself is not rewritten", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const store = UnifiedStore.open(storeFileOf(root), { create: true });
  try {
    store.transaction(() => store.writeDashboard({ schemaVersion: 1, updatedAt: "2026-11-20T00:00:00.000Z", projects: [card("post")] }));
    const before = store.dashboard();
    store.recordRun(runFactsOf({ ...syntheticRun("old", "long_draft"), status: "cancelled", task: null }), { projectId: "post", channel: "blog" }, "2026-11-20T00:00:00.000Z");
    store.recordRun(runFactsOf(syntheticRun("current")), { projectId: "post", channel: "blog" }, "2026-11-26T00:00:00.000Z");
    const progress = projectProgress(store.runs()).get("post")!;
    assert.equal(progress.runId, "current");
    assert.equal(progress.stepTitle, "기억 되살리기");
    assert.equal(progress.waitingOn, "input");
    assert.equal(progress.summary, "블로그 v3 · 기억 되살리기 · 입력 대기");
    assert.equal(progress.link, "/?workflow=1&run=current");
    assert.equal(progress.openRuns, 1);
    // Derived, never written back: stage and next action stay what the user set.
    assert.deepEqual(store.dashboard(), before);
    assert.equal(store.dashboard().projects[0].stage, "idea");
    // An unchanged run is not rewritten, so updatedAt means the run moved.
    store.recordRun(runFactsOf(syntheticRun("current")), { projectId: "post", channel: "blog" }, "2026-11-27T00:00:00.000Z");
    assert.equal(store.run("current")!.updatedAt, "2026-11-26T00:00:00.000Z");
  } finally {
    closeProfileStores();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("migration: dry-run writes nothing, apply copies everything, a rerun is unchanged, verify passes", async () => {
  const f = await legacyProfile();
  try {
    const beforeProfile = await tree(f.profile), beforeWorkflows = await tree(f.workflows);
    const dry = await migrate(f, "dry-run");
    assert.deepEqual(await tree(f.profile), beforeProfile);
    assert.deepEqual(await tree(f.workflows), beforeWorkflows);
    assert.equal(existsSync(storeFileOf(f.profile)), false);
    assert.equal(dry.result, "planned");
    assert.deepEqual(dry.counts, {
      projects: 4, publications: 2, outputs: 4, blogProjects: 3, runs: 4, runsLinked: 1, runsInferred: 1,
      runsLinkedByFlag: 0, runsUnlinked: 2, forms: 1, blogReferences: 1, legacyBlogProjects: 2,
    });
    assert.deepEqual(dry.inferredLinks, [{ runId: f.runs.inferred, projectId: "card-recall" }]);
    const failures = (r: MigrationReport) => r.linkFailures.map((x) => `${x.kind}:${x.id}`).sort();
    assert.deepEqual(failures(dry), [
      `form:form-ghost`, `legacy-blog-project:gone`, `run:${f.runs.ghost}`, `run:${f.runs.orphan}`,
    ].sort());

    const applied = await migrate(f, "apply");
    assert.equal(applied.result, "created");
    assert.deepEqual({ ...applied, mode: "dry-run", result: "planned", backup: null }, dry);
    // Sources are untouched and backed up.
    const profileNow = await tree(f.profile);
    for (const [file, value] of Object.entries(beforeProfile)) assert.equal(profileNow[file], value, file);
    assert.deepEqual(await tree(f.workflows), beforeWorkflows);
    const manifest = JSON.parse(await readFile(path.join(applied.backup!, "manifest.json"), "utf8"));
    assert.deepEqual(Object.keys(manifest.files).sort(), ["blog-projects.json", "blog-results.json", "dashboard.json", "workflows/checkpoints.sqlite", "workflows/runs.sqlite"]);

    const store = profileStore(f.profile)!;
    assert.deepEqual(store.dashboard(), f.dashboard);
    assert.deepEqual(await new LocalStore(f.profile).load(), f.dashboard);
    assert.equal(store.runs().length, 4);
    assert.equal(store.run(f.runs.named)!.projectId, "card-blog");
    assert.equal(store.run(f.runs.inferred)!.projectId, "card-recall");
    assert.equal(store.run(f.runs.ghost)!.projectId, null);
    assert.deepEqual([...store.blogProjectIds()].sort(), ["card-blog", "card-markup", "card-recall"]);
    assert.deepEqual(store.blogReferences(), [{ id: "ref-1", directory: "/synthetic/reference", projectId: null }]);
    const digest = store.digest();

    const again = await migrate(f, "apply");
    assert.equal(again.result, "unchanged");
    assert.equal(again.backup, null);
    assert.equal(profileStore(f.profile)!.digest(), digest);
    const verified = await migrate(f, "verify");
    assert.equal(verified.result, "verified");
    assert.deepEqual(verified.mismatches, []);

    // Once the store is in use it is the source of truth: apply refuses, verify reports the drift.
    await new LocalStore(f.profile).update((d) => ({ ...d, projects: d.projects.map((p) => (p.id === "card-plain" ? { ...p, nextAction: "바뀜" } : p)) }));
    assert.equal(JSON.parse(await readFile(path.join(f.profile, "dashboard.json"), "utf8")).projects[3].nextAction, "첫 단계");
    await assert.rejects(migrate(f, "apply"), (e) => e instanceof MigrationRefused && e.code === "STORE_DIVERGED");
    const drift = await migrate(f, "verify");
    assert.equal(drift.result, "mismatch");
    assert.ok(drift.mismatches.some((m) => m.includes("card-plain")));
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("migration refuses while the app runs, and --link ties runs that name no card", async () => {
  const f = await legacyProfile();
  try {
    await symlink(`synthetic-host-${process.pid}`, path.join(f.profile, "SingletonLock"));
    await assert.rejects(migrate(f, "dry-run"), (e) => e instanceof MigrationRefused && e.code === "APP_RUNNING");
    await assert.rejects(migrate(f, "apply"), (e) => e instanceof MigrationRefused && e.code === "APP_RUNNING");
    assert.equal(existsSync(storeFileOf(f.profile)), false);
    await rm(path.join(f.profile, "SingletonLock"));
    await assert.rejects(migrate(f, "apply", { [f.runs.orphan]: "nope" }), (e) => e instanceof MigrationRefused && e.code === "UNKNOWN_LINK");
    const applied = await migrate(f, "apply", { [f.runs.orphan]: "card-plain" });
    assert.equal(applied.counts.runsLinkedByFlag, 1);
    assert.equal(applied.counts.runsUnlinked, 1);
    const store = profileStore(f.profile)!;
    assert.equal(store.run(f.runs.orphan)!.projectId, "card-plain");
    // A leftover unlinked run is fixed later with link-run.
    assert.equal(store.linkRun(f.runs.ghost, "card-plain").projectId, "card-plain");
    assert.throws(() => store.linkRun(f.runs.ghost, "missing"), /PROJECT_NOT_FOUND/);
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("after migration a run needs an existing card, and its record follows the run", async () => {
  const f = await legacyProfile();
  await migrate(f, "apply");
  const runtime = await WorkflowRuntime.open(f.workflows, { projects: new ProjectRegistry(f.profile) });
  try {
    const base = { title: "new", workspace: f.recallFolder, instructions: "Synthetic", trackedFiles: ["source.md"], maxRevisions: 1 };
    await assert.rejects(runtime.create(base), /PROJECT_REQUIRED/);
    await assert.rejects(runtime.create({ ...base, projectId: "ghost" }), /PROJECT_NOT_FOUND/);
    await assert.rejects(runtime.createForm({ projectId: "ghost" }), /PROJECT_NOT_FOUND/);
    let run = await runtime.create({ ...base, projectId: "card-plain" });
    const store = profileStore(f.profile)!;
    assert.deepEqual(
      (({ projectId, channel, origin, status, stage, waitingOn }) => ({ projectId, channel, origin, status, stage, waitingOn }))(store.run(run.runId)!),
      { projectId: "card-plain", channel: "blog", origin: "runtime", status: "waiting", stage: "prepare", waitingOn: "task" },
    );
    assert.ok(store.blogProjectIds().has("card-plain"));
    await writeFile(path.join(f.recallFolder, "draft.md"), "Synthetic draft\n");
    run = await runtime.submit({ runId: run.runId, taskId: run.task!.taskId, outcome: "done", summary: "준비 완료", evidence: ["draft.md"] });
    assert.equal(store.run(run.runId)!.stage, run.stage);
    assert.equal(projectProgress(store.runs()).get("card-plain")!.runId, run.runId);
    // Forms now live in the store (the migrated one is there too).
    assert.ok(store.db.prepare("SELECT 1 FROM experience_records WHERE run_id='form-ghost'").get());
  } finally {
    await runtime.close();
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("blog list is a store query: a recall-stage card without a manuscript is listed", async () => {
  const f = await legacyProfile();
  try {
    // Before migration: only the card with a markup manuscript.
    const legacy = await scanBlogProjects(f.profile);
    assert.deepEqual(legacy.projects.map((p) => p.id), ["card-markup"]);
    assert.deepEqual(legacy.pending, []);
    await migrate(f, "apply");
    const store = profileStore(f.profile)!;
    store.recordRun(runFactsOf(syntheticRun(f.runs.inferred)), { channel: "blog" });
    const { projects, pending } = await scanBlogProjects(f.profile);
    assert.deepEqual(projects.map((p) => p.id), ["card-markup"]);
    assert.deepEqual(pending.map((p) => p.id).sort(), ["card-blog", "card-recall"]);
    const recall = pending.find((p) => p.id === "card-recall")!;
    assert.equal(recall.manuscript, false);
    assert.equal(recall.progress?.summary, "블로그 v3 · 기억 되살리기 · 입력 대기");
    assert.ok(!pending.some((p) => p.id === "card-plain"));
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("merging cards hands the merged card's runs to the surviving card", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const store = UnifiedStore.open(storeFileOf(root), { create: true });
  try {
    store.transaction(() => store.writeDashboard({ schemaVersion: 1, updatedAt: "2026-11-20T00:00:00.000Z", projects: [card("keep"), card("merged")] }));
    store.recordRun(runFactsOf(syntheticRun("r")), { projectId: "merged", channel: "blog" });
    const production = { schemaVersion: 1 as const, edits: [], mergedIds: ["merged"], exports: [] };
    store.transaction(() =>
      store.writeDashboard({ ...store.dashboard(), projects: [card("keep", { production } as Partial<Project>)] }),
    );
    assert.equal(store.run("r")!.projectId, "keep");
    assert.deepEqual([...store.blogProjectIds()], ["keep"]);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
