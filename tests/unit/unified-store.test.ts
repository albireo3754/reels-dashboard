import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Dashboard, Project } from "../../src/domain/content/project";
import { LocalStore } from "../../src/backend/storage/local-store";
import { closeProfileStores, profileStore, storeFileOf, UnifiedStore } from "../../src/backend/storage/unified-store";
import { sqlite } from "../../src/backend/storage/sqlite";
import { finishedBlogProjects, projectProgress, runFactsOf } from "../../src/domain/content/project-progress";
import type { WorkflowRun } from "../../src/domain/workflow/workflow";
import { WorkflowRuntime } from "../../src/backend/workflow/runtime";
import { ProjectRegistry } from "../../src/backend/workflow/project-registry";
import { migrateStore, MigrationRefused, type MigrationReport } from "../../src/backend/migration/store-migrate";
import { scanBlogProjects } from "../../src/backend/blog/blog-projects";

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

/** A run of the retired built-in blog-v3, waiting at its recall input step: old runs stay readable from their snapshot. */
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
    definition: { file: "builtin:blog-v3", sha256: "0", source: "", definition: { id: "blog-v3", title: "블로그 v3 · 긴 초안 전 공정", entry: "long_draft", steps } } as never,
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
    assert.equal(progress.summary, "블로그 · 기억 되살리기 · 입력 대기");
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

test("a finished run counts as a finished blog by its definition id; a v2 file gets the id column", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const file = storeFileOf(root);
  let store = UnifiedStore.open(file, { create: true });
  try {
    store.transaction(() => store.writeDashboard({ schemaVersion: 1, updatedAt: "2026-11-20T00:00:00.000Z", projects: [card("old"), card("shared"), card("renamed"), card("other")] }));
    const ready = (runId: string) => ({ ...runFactsOf(syntheticRun(runId)), status: "ready" as const, waitingOn: null });
    // An old run of the retired built-in, and a run of the shared definition file.
    store.recordRun(ready("old-v3"), { projectId: "old", channel: "blog" });
    store.recordRun({ ...ready("file-v3"), definition: "/synthetic/workflows/blog-v3.yaml" }, { projectId: "shared", channel: "blog" });
    // The same flow after it was renamed to `blog`.
    store.recordRun({ ...ready("renamed"), definition: "/synthetic/workflows/blog.yaml", definitionId: "blog" }, { projectId: "renamed", channel: "blog" });
    store.recordRun({ ...ready("other"), definition: "/synthetic/workflows/notes.yaml", definitionId: "notes" }, { projectId: "other", channel: "blog" });
    assert.deepEqual([store.run("old-v3")!.definitionId, store.run("file-v3")!.definitionId], ["blog-v3", "blog-v3"]);
    assert.deepEqual([...finishedBlogProjects(store.runs())].sort(), ["old", "renamed", "shared"]);
    store.close();
    // A file written by the previous schema: the built-in rows get their id when it is opened.
    const db = new (sqlite().DatabaseSync)(file);
    db.exec("ALTER TABLE workflow_runs DROP COLUMN definition_id; PRAGMA user_version = 2;");
    db.close();
    store = UnifiedStore.open(file);
    assert.deepEqual(
      ["old-v3", "file-v3"].map((id) => store.run(id)!.definitionId),
      ["blog-v3", null],
      "the runtime fills file runs when it opens and rewrites every record",
    );
    store.recordRun(runFactsOf({ ...syntheticRun("file-v3"), status: "ready", task: null }), { channel: "blog" });
    assert.equal(store.run("file-v3")!.definitionId, "blog-v3");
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
      runsLinkedByFlag: 0, runsUnlinked: 2, runsMissing: 0, forms: 1, blogReferences: 1, legacyBlogProjects: 2,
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
    assert.equal(recall.progress?.summary, "블로그 · 기억 되살리기 · 입력 대기");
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

// ── Review fixes (Astra, PR #73): each test reproduces one finding ─────────────────────────

const card0 = (f: { profile: string }) => JSON.parse(readFileSync(path.join(f.profile, "dashboard.json"), "utf8")) as Dashboard;
async function writeDashboardJson(f: { profile: string }, change: (d: Dashboard & Record<string, unknown>) => void) {
  const d = card0(f) as Dashboard & Record<string, unknown>;
  change(d);
  await writeFile(path.join(f.profile, "dashboard.json"), JSON.stringify(d, null, 2) + "\n");
}

test("must 1: a running workflow server (app closed) blocks every migration mode", async () => {
  const f = await legacyProfile();
  // Standalone server: no Electron lock, no app connection.json, but a live runs.sqlite owner.
  const runtime = await WorkflowRuntime.open(f.workflows, { projects: new ProjectRegistry(f.profile) });
  try {
    for (const mode of ["dry-run", "apply", "verify"] as const)
      await assert.rejects(migrate(f, mode), (e) => e instanceof MigrationRefused && e.code === "APP_RUNNING" && /워크플로 서버/.test(e.message), mode);
    assert.equal(existsSync(storeFileOf(f.profile)), false);
  } finally {
    await runtime.close();
  }
  try {
    // Once it stops the migration goes through.
    assert.equal((await migrate(f, "apply")).result, "created");
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("must 1: the migration lock keeps a second migrator and a starting workflow server out", async () => {
  const f = await legacyProfile();
  try {
    // Two applies at once in one process: the second finds the lock.
    const results = await Promise.allSettled([migrate(f, "apply"), migrate(f, "apply")]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    assert.ok(refused.reason instanceof MigrationRefused && refused.reason.code === "MIGRATION_RUNNING");
    assert.equal(existsSync(path.join(f.profile, "reels.sqlite.migrate-lock")), false, "lock released");
    // A lock held by another live process (the parent stands in for it).
    await writeFile(path.join(f.profile, "reels.sqlite.migrate-lock"), JSON.stringify({ pid: process.ppid }));
    await assert.rejects(migrate(f, "verify"), (e) => e instanceof MigrationRefused && e.code === "MIGRATION_RUNNING");
    await assert.rejects(WorkflowRuntime.open(f.workflows, { projects: new ProjectRegistry(f.profile) }), /STORE_MIGRATING/);
    // The refused server left no owner row behind.
    await rm(path.join(f.profile, "reels.sqlite.migrate-lock"));
    assert.equal((await migrate(f, "verify")).result, "verified");
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("must 2: a card read is one snapshot, so a concurrent publish is not overwritten", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const seed = UnifiedStore.open(storeFileOf(root), { create: true });
  seed.transaction(() =>
    seed.writeDashboard({ schemaVersion: 1, updatedAt: "2026-11-20T00:00:00.000Z", projects: [card("post", { publications: [{ channel: "blog", status: "planned", url: "" }] })] }),
  );
  seed.close();
  const other = UnifiedStore.open(storeFileOf(root));
  try {
    const reader = profileStore(root)!;
    // Right after the reader's first SELECT (the outputs), another connection publishes the post.
    const prepare = reader.db.prepare.bind(reader.db);
    let fired = false;
    reader.db.prepare = ((sql: string) => {
      const statement = prepare(sql);
      if (fired || !sql.includes("FROM outputs WHERE publication IS NOT NULL")) return statement;
      const all = statement.all.bind(statement);
      statement.all = ((...args: never[]) => {
        const rows = all(...args);
        if (!fired) {
          fired = true;
          const d = other.dashboard();
          d.projects[0].publications = [{ channel: "blog", status: "published", url: "https://example.com/post", publishedAt: "2026-11-21" }];
          other.transaction(() => other.writeDashboard(d, d.updatedAt));
        }
        return rows;
      }) as typeof statement.all;
      return statement;
    }) as typeof reader.db.prepare;
    await new LocalStore(root).update((d) => ({ ...d, projects: d.projects.map((p) => ({ ...p, nextAction: "다음 단계" })) }));
    reader.db.prepare = prepare as typeof reader.db.prepare;
    assert.ok(fired);
    const final = other.dashboard().projects[0];
    assert.equal(final.nextAction, "다음 단계");
    assert.deepEqual(final.publications, [{ channel: "blog", status: "published", url: "https://example.com/post", publishedAt: "2026-11-21" }]);
  } finally {
    other.close();
    closeProfileStores();
    await rm(root, { recursive: true, force: true });
  }
});

test("must 3: unknown card fields survive apply and later saves, and verify checks them", async () => {
  const f = await legacyProfile();
  try {
    await writeDashboardJson(f, (d) => {
      (d.projects[3] as unknown as Record<string, unknown>).futureMetadata = { keep: "important" };
    });
    assert.deepEqual((await migrate(f, "dry-run")).unpreservable, []);
    assert.equal((await migrate(f, "apply")).result, "created");
    const store = profileStore(f.profile)!;
    const row = () => JSON.parse(String((store.db.prepare("SELECT data FROM projects WHERE id='card-plain'").get() as { data: string }).data));
    assert.deepEqual(row().futureMetadata, { keep: "important" });
    assert.equal((await migrate(f, "verify")).result, "verified");
    // The app's strict view leaves it out, but a save through it does not drop it.
    assert.equal("futureMetadata" in store.dashboard().projects[3], false);
    await new LocalStore(f.profile).update((d) => ({ ...d, projects: d.projects.map((p) => (p.id === "card-plain" ? { ...p, nextAction: "바뀜" } : p)) }));
    assert.deepEqual(row().futureMetadata, { keep: "important" });
    assert.equal(row().nextAction, "바뀜");
    // Verify compares the stored card with the raw source, not two normalized copies.
    const fresh = await legacyProfile();
    try {
      await writeDashboardJson(fresh, (d) => {
        (d.projects[3] as unknown as Record<string, unknown>).futureMetadata = { keep: "important" };
      });
      await migrate(fresh, "apply");
      const s2 = profileStore(fresh.profile)!;
      s2.db.prepare("UPDATE projects SET data=json_remove(data,'$.futureMetadata') WHERE id='card-plain'").run();
      const drift = await migrate(fresh, "verify");
      assert.equal(drift.result, "mismatch");
      assert.ok(drift.mismatches.some((m) => m.includes("card-plain") && m.includes("futureMetadata")), drift.mismatches.join("\n"));
    } finally {
      await rm(fresh.root, { recursive: true, force: true });
    }
    // A field the store cannot keep is refused before anything is written.
    const top = await legacyProfile();
    try {
      await writeDashboardJson(top, (d) => {
        d.futureDashboardField = 1;
      });
      assert.deepEqual((await migrate(top, "dry-run")).unpreservable, ["dashboard.futureDashboardField"]);
      await assert.rejects(migrate(top, "apply"), (e) => e instanceof MigrationRefused && e.code === "UNPRESERVABLE_FIELDS");
      assert.equal(existsSync(storeFileOf(top.profile)), false);
    } finally {
      await rm(top.root, { recursive: true, force: true });
    }
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("must 4: a migrated blog project stays listed after an unrelated card is saved", async () => {
  const f = await legacyProfile();
  try {
    await migrate(f, "apply");
    const store = profileStore(f.profile)!;
    // card-markup: a manuscript (and the old registry), no publication, no run.
    assert.ok(store.blogProjectIds().has("card-markup"));
    await new LocalStore(f.profile).update((d) => ({ ...d, projects: d.projects.map((p) => (p.id === "card-plain" ? { ...p, nextAction: "다른 카드" } : p)) }));
    assert.ok(store.blogProjectIds().has("card-markup"));
    assert.deepEqual((await scanBlogProjects(f.profile)).projects.map((p) => p.id), ["card-markup"]);
    // A manuscript linked after the migration registers the same way.
    const manuscript = path.join(f.markupFolder, "second.md");
    await writeFile(manuscript, "---\nmarkup: 1\ntitle: Second\nmedia: media\n---\n\n본문\n");
    await new LocalStore(f.profile).update((d) => ({
      ...d,
      projects: d.projects.map((p) => (p.id === "card-plain" ? { ...p, resources: [{ role: "document", path: manuscript, label: "원고" }] } : p)),
    }));
    assert.deepEqual((await scanBlogProjects(f.profile)).projects.map((p) => p.id).sort(), ["card-markup", "card-plain"]);
    await new LocalStore(f.profile).update((d) => ({ ...d, projects: d.projects.map((p) => (p.id === "card-recall" ? { ...p, nextAction: "또 다른 카드" } : p)) }));
    assert.ok(store.blogProjectIds().has("card-plain"));
    // Only an explicit release ends a registration.
    store.releaseOutput("card-markup", "blog");
    assert.equal(store.blogProjectIds().has("card-markup"), false);
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("must 5: a run listed without a checkpoint fails apply and verify instead of counting as 0", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const profile = path.join(root, "profile"), workflows = path.join(root, "workflows");
  await mkdir(profile, { recursive: true });
  await mkdir(workflows, { recursive: true });
  await writeFile(path.join(profile, "dashboard.json"), JSON.stringify({ schemaVersion: 1, updatedAt: "2026-11-20T00:00:00.000Z", projects: [card("a")] }));
  const db = new (sqlite().DatabaseSync)(path.join(workflows, "runs.sqlite"));
  db.exec("CREATE TABLE runs (id TEXT PRIMARY KEY); INSERT INTO runs VALUES ('lost-run')");
  db.close();
  const f = { profile, workflows };
  try {
    const dry = await migrate(f, "dry-run");
    assert.equal(dry.counts.runsMissing, 1);
    assert.deepEqual(dry.missingRuns.map((m) => [m.runId, m.accepted]), [["lost-run", false]]);
    await assert.rejects(migrate(f, "apply"), (e) => e instanceof MigrationRefused && e.code === "RUNS_MISSING");
    assert.equal(existsSync(storeFileOf(profile)), false);
    // Leaving it out has to be said explicitly, and verify remembers that choice.
    await assert.rejects(
      migrateStore({ mode: "apply", profile, workflowRoot: workflows, acceptMissingRuns: ["typo"] }),
      (e) => e instanceof MigrationRefused && e.code === "UNKNOWN_LINK",
    );
    const applied = await migrateStore({ mode: "apply", profile, workflowRoot: workflows, acceptMissingRuns: ["lost-run"] });
    assert.equal(applied.result, "created");
    assert.equal((await migrate(f, "verify")).result, "verified");
  } finally {
    closeProfileStores();
    await rm(root, { recursive: true, force: true });
  }
  // A run id whose checkpoint is missing next to readable runs.
  const g = await legacyProfile();
  try {
    const runsDb = new (sqlite().DatabaseSync)(path.join(g.workflows, "runs.sqlite"));
    runsDb.exec("INSERT INTO runs VALUES ('lost-run')");
    runsDb.close();
    const dry = await migrate(g, "dry-run");
    assert.deepEqual(dry.missingRuns.map((m) => m.runId), ["lost-run"]);
    assert.match(dry.missingRuns[0].reason, /checkpoint가 없어요/);
    assert.equal(dry.counts.runs, 4);
    await assert.rejects(migrate(g, "apply"), (e) => e instanceof MigrationRefused && e.code === "RUNS_MISSING");
  } finally {
    closeProfileStores();
    await rm(g.root, { recursive: true, force: true });
  }
});

test("must 6: verify compares every run field and every row in both directions", async () => {
  const f = await legacyProfile();
  try {
    // --link given at apply is reused by verify.
    await migrate(f, "apply", { [f.runs.orphan]: "card-plain" });
    assert.equal((await migrate(f, "verify")).result, "verified");
    const store = profileStore(f.profile)!;
    store.db.prepare("UPDATE workflow_runs SET title='CORRUPTED', status='ready', stage='final' WHERE id=?").run(f.runs.named);
    let drift = await migrate(f, "verify");
    assert.equal(drift.result, "mismatch");
    assert.ok(drift.mismatches.includes(`workflow_runs ${f.runs.named}: differs (title, status, stage)`), drift.mismatches.join("\n"));
    store.db.prepare("UPDATE workflow_runs SET title='named', status='waiting', stage='prepare' WHERE id=?").run(f.runs.named);
    assert.equal((await migrate(f, "verify")).result, "verified");
    // Extra rows only in the store.
    store.recordRun({ ...runFactsOf(syntheticRun("extra-run")) }, { projectId: "card-plain", channel: "instagram" });
    store.db.prepare("INSERT INTO experience_records(run_id,data) VALUES('extra-form','{}')").run();
    drift = await migrate(f, "verify");
    for (const expected of ["workflow_runs extra-run: only in store", "experience_records extra-form: only in store", "outputs card-plain/instagram: only in store"])
      assert.ok(drift.mismatches.includes(expected), `${expected}\n${drift.mismatches.join("\n")}`);
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("must 7: after link-run, the runtime context and the run's forms follow the new card", async () => {
  const f = await legacyProfile();
  // A run of card-blog with a workflow form, as the runtime registers it.
  const db = new (sqlite().DatabaseSync)(path.join(f.workflows, "runs.sqlite"));
  const form = { schemaVersion: 1, formId: f.runs.named, workflowRunId: f.runs.named, projectId: "card-blog", workspace: f.recallFolder, revision: 3, status: "draft", answers: [{ questionId: "q", text: "원문" }], form: { title: "t", questions: [] } };
  db.prepare("INSERT INTO experience_records(run_id,data) VALUES(?,?)").run(f.runs.named, JSON.stringify(form));
  // The orphan run's form names no card; --link gives both the same owner.
  db.prepare("INSERT INTO experience_records(run_id,data) VALUES(?,?)").run(f.runs.orphan, JSON.stringify({ ...form, formId: f.runs.orphan, workflowRunId: f.runs.orphan, projectId: "" }));
  db.close();
  try {
    await migrate(f, "apply", { [f.runs.orphan]: "card-plain" });
    let runtime = await WorkflowRuntime.open(f.workflows, { projects: new ProjectRegistry(f.profile) });
    try {
      assert.equal(runtime.listForms({ projectId: "card-plain" }).forms.length, 1);
      assert.equal((await runtime.context({ runId: f.runs.orphan })).projectId, "card-plain");
    } finally {
      await runtime.close();
    }
    profileStore(f.profile)!.linkRun(f.runs.named, "card-recall");
    runtime = await WorkflowRuntime.open(f.workflows, { projects: new ProjectRegistry(f.profile) });
    try {
      const state = {
        storeOwner: profileStore(f.profile)!.run(f.runs.named)!.projectId,
        contextOwner: (await runtime.context({ runId: f.runs.named })).projectId,
        runOwner: (await runtime.get({ runId: f.runs.named })).projectId,
        formsForNewOwner: runtime.listForms({ projectId: "card-recall" }).forms.length,
        formsForOldOwner: runtime.listForms({ projectId: "card-blog" }).forms.length,
      };
      assert.deepEqual(state, { storeOwner: "card-recall", contextOwner: "card-recall", runOwner: "card-recall", formsForNewOwner: 1, formsForOldOwner: 0 });
      // Answers, revision and the form snapshot are kept.
      const moved = runtime.listForms({ projectId: "card-recall" }).forms[0] as unknown as typeof form;
      assert.deepEqual({ ...moved, projectId: "card-blog" }, form);
    } finally {
      await runtime.close();
    }
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("should 1: a failed run record is retried and reported until it is saved", async () => {
  const f = await legacyProfile();
  await migrate(f, "apply");
  class Flaky extends ProjectRegistry {
    failures = 2;
    override record(run: WorkflowRun) {
      if (run.title === "flaky" && this.failures > 0) {
        this.failures--;
        throw new Error("SQLITE_BUSY: synthetic");
      }
      super.record(run);
    }
  }
  const retry = WorkflowRuntime.recordRetryMs;
  WorkflowRuntime.recordRetryMs = 20;
  const registry = new Flaky(f.profile);
  registry.failures = 0;
  const runtime = await WorkflowRuntime.open(f.workflows, { projects: registry });
  const error = console.error;
  console.error = () => {};
  try {
    registry.failures = 2;
    const run = await runtime.create({ title: "flaky", workspace: f.recallFolder, instructions: "Synthetic", trackedFiles: ["source.md"], maxRevisions: 1, projectId: "card-plain" });
    assert.deepEqual(runtime.storeRecords().pending.map((p) => p.runId), [run.runId]);
    assert.equal((await runtime.context({ runId: run.runId })).storeRecord.saved, false);
    assert.equal(profileStore(f.profile)!.run(run.runId), undefined);
    // No further action on the run: the retry timer saves it.
    for (let i = 0; i < 100 && runtime.storeRecords().pending.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(runtime.storeRecords().pending, []);
    assert.equal(profileStore(f.profile)!.run(run.runId)!.projectId, "card-plain");
    assert.equal((await runtime.context({ runId: run.runId })).storeRecord.saved, true);
  } finally {
    console.error = error;
    WorkflowRuntime.recordRetryMs = retry;
    await runtime.close();
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("should 3: the backup manifest names WAL side files, and an unused --link is an error", async () => {
  const f = await legacyProfile();
  // Keep a WAL open on checkpoints.sqlite so the side file exists while the backup is taken.
  const wal = new (sqlite().DatabaseSync)(path.join(f.workflows, "checkpoints.sqlite"));
  try {
    wal.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE IF NOT EXISTS synthetic_wal(x); INSERT INTO synthetic_wal VALUES (1)");
    await assert.rejects(migrate(f, "apply", { "no-such-run": "card-plain" }), (e) => e instanceof MigrationRefused && e.code === "UNKNOWN_LINK" && /no-such-run/.test(e.message));
    const applied = await migrate(f, "apply");
    const manifest = JSON.parse(await readFile(path.join(applied.backup!, "manifest.json"), "utf8"));
    assert.ok(existsSync(path.join(f.workflows, "checkpoints.sqlite-wal")));
    assert.match(manifest.files["workflows/checkpoints.sqlite-wal"], /^[0-9a-f]{64}$/);
    assert.equal(
      manifest.files["workflows/checkpoints.sqlite-wal"],
      createHash("sha256").update(await readFile(path.join(applied.backup!, "workflows", "checkpoints.sqlite-wal"))).digest("hex"),
    );
  } finally {
    wal.close();
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("should 4: the backup restores — every manifest hash matches its copy and the copied SQLite files open with the same runs", async () => {
  const f = await legacyProfile();
  try {
    const applied = await migrate(f, "apply");
    const dir = applied.backup!;
    const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as { files: Record<string, string> };
    const restored = new Map<string, Buffer>();
    for (const [name, hash] of Object.entries(manifest.files)) {
      const copy = await readFile(path.join(dir, name));
      assert.equal(createHash("sha256").update(copy).digest("hex"), hash, `${name}: manifest hash`);
      restored.set(name, copy);
    }
    assert.deepEqual(JSON.parse(restored.get("dashboard.json")!.toString("utf8")), f.dashboard);
    // Opening the copies is the restore drill: the runs and their form records come back from the backup alone.
    const runs = new (sqlite().DatabaseSync)(path.join(dir, "workflows", "runs.sqlite"), { readOnly: true });
    try {
      assert.equal((runs.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
      const ids = (runs.prepare("SELECT id FROM runs ORDER BY id").all() as { id: string }[]).map((row) => row.id);
      assert.deepEqual(ids, Object.values(f.runs).sort());
      assert.ok(runs.prepare("SELECT 1 FROM experience_records WHERE run_id = ?").get("form-ghost"), "the form record is in the copy");
    } finally {
      runs.close();
    }
    const checkpoints = new (sqlite().DatabaseSync)(path.join(dir, "workflows", "checkpoints.sqlite"), { readOnly: true });
    try {
      assert.equal((checkpoints.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok");
      const tables = (checkpoints.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name);
      assert.ok(tables.includes("checkpoints"), `missing checkpoints table: ${tables.join(", ")}`);
    } finally {
      checkpoints.close();
    }
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("round 2 A-1: a card save that started before a migration lands in the store, never in dashboard.json", async () => {
  const f = await legacyProfile();
  try {
    const before = readFileSync(path.join(f.profile, "dashboard.json"), "utf8");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const saving = new LocalStore(f.profile).update(async (d) => {
      calls++;
      if (calls === 1) await gate; // still on dashboard.json when the change starts
      return { ...d, projects: d.projects.map((c) => (c.id === "card-plain" ? { ...c, nextAction: "edited during migration" } : c)) };
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await migrate(f, "apply")).result, "created");
    release();
    const saved = await saving;
    assert.equal(saved.projects.find((c) => c.id === "card-plain")?.nextAction, "edited during migration");
    assert.equal(calls, 2, "the change is recomputed on the unified store");
    assert.equal(readFileSync(path.join(f.profile, "dashboard.json"), "utf8"), before, "the retired file is untouched");
    assert.equal(profileStore(f.profile)!.dashboard().projects.find((c) => c.id === "card-plain")?.nextAction, "edited during migration");
    // A save pinned to the old revision is stale instead of silently re-applied.
    const pinned = new LocalStore(f.profile).update((d) => d, "1999-01-01T00:00:00.000Z");
    await assert.rejects(pinned, /STALE_DASHBOARD/);
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("round 2 A-1: dashboard.json saves wait for the migration lock and see the switch", async () => {
  const f = await legacyProfile();
  try {
    const { acquireMigrationLock } = await import("../../src/backend/storage/unified-store");
    const lock = acquireMigrationLock(f.profile);
    assert.ok("release" in lock);
    let done = false;
    const saving = new LocalStore(f.profile)
      .update((d) => ({ ...d, projects: d.projects.map((c) => (c.id === "card-plain" ? { ...c, nextAction: "after lock" } : c)) }))
      .then((d) => ((done = true), d));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(done, false, "the save waits while the lock is held");
    lock.release();
    const saved = await saving;
    assert.equal(saved.projects.find((c) => c.id === "card-plain")?.nextAction, "after lock");
    assert.equal(card0(f).projects.find((c) => c.id === "card-plain")?.nextAction, "after lock");
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("round 2 A-2: after --accept-missing-run the workflow server opens and resumes the healthy runs", async () => {
  const f = await legacyProfile();
  try {
    const runsDb = new (sqlite().DatabaseSync)(path.join(f.workflows, "runs.sqlite"));
    runsDb.exec("INSERT INTO runs VALUES ('6f1d2c3b-0000-4000-8000-000000000001')");
    runsDb.close();
    const applied = await migrateStore({
      mode: "apply", profile: f.profile, workflowRoot: f.workflows,
      links: { [f.runs.ghost]: "card-plain", [f.runs.orphan]: "card-plain" },
      acceptMissingRuns: ["6f1d2c3b-0000-4000-8000-000000000001"],
    });
    assert.equal(applied.result, "created");
    const runtime = await WorkflowRuntime.open(f.workflows, { projects: new ProjectRegistry(f.profile) });
    try {
      const listed = (await runtime.list()).map((r) => r.runId).sort();
      assert.deepEqual(listed, Object.values(f.runs).sort());
      assert.equal((await runtime.get({ runId: f.runs.named })).status, "waiting");
    } finally {
      await runtime.close();
    }
    // The source keeps the accepted id (sources are never changed).
    const check = new (sqlite().DatabaseSync)(path.join(f.workflows, "runs.sqlite"));
    assert.ok(check.prepare("SELECT 1 FROM runs WHERE id=?").get("6f1d2c3b-0000-4000-8000-000000000001"));
    check.close();
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("a lock file whose pid is not written yet is not taken over; an old unreadable one is", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  try {
    const { acquireMigrationLock, migrationLockOf } = await import("../../src/backend/storage/unified-store");
    const { utimesSync } = await import("node:fs");
    await writeFile(migrationLockOf(root), ""); // another holder between create and write
    const busy = acquireMigrationLock(root);
    assert.ok("heldBy" in busy, "a fresh lock without a pid stays with its creator");
    assert.equal(readFileSync(migrationLockOf(root), "utf8"), "", "and is not removed");
    const old = new Date(Date.now() - 10_000);
    utimesSync(migrationLockOf(root), old, old);
    const taken = acquireMigrationLock(root);
    assert.ok("release" in taken, "an abandoned unreadable lock is replaced");
    taken.release();
    assert.equal(existsSync(migrationLockOf(root)), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a lock whose holder finishes writing its pid between the two reads is kept", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  try {
    const { acquireMigrationLock, migrationLockOf } = await import("../../src/backend/storage/unified-store");
    const { utimesSync, writeFileSync: write } = await import("node:fs");
    const file = migrationLockOf(root);
    await writeFile(file, "");
    const old = new Date(Date.now() - 10_000);
    utimesSync(file, old, old); // looks abandoned on the first read
    const holderPid = process.pid; // a live holder
    let reads = 0;
    const read = (f: string) => {
      reads++;
      // The holder completes its write after the lock was judged abandoned, before the
      // re-read that guards the removal.
      if (reads === 2) write(f, JSON.stringify({ pid: holderPid }) + "\n");
      return readFileSync(f, "utf8");
    };
    const result = acquireMigrationLock(root, (pid) => pid === holderPid, read);
    assert.ok("heldBy" in result && result.heldBy === holderPid, "the finished holder keeps its lock");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, holderPid);
    assert.ok(reads >= 3, "the lock was judged again instead of removed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a dashboard.json save in progress never looks like a migration to the workflow server", async () => {
  const f = await legacyProfile();
  try {
    const { acquireDashboardWriteLock, migrationHolder } = await import("../../src/backend/storage/unified-store");
    const writing = acquireDashboardWriteLock(f.profile);
    assert.ok("release" in writing);
    try {
      assert.equal(migrationHolder(f.profile), undefined);
      assert.doesNotThrow(() => new ProjectRegistry(f.profile).assertNotMigrating());
      const runtime = await WorkflowRuntime.open(f.workflows, { projects: new ProjectRegistry(f.profile) });
      await runtime.close();
    } finally {
      writing.release();
    }
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("apply waits for a dashboard.json save that is writing, then migrates", async () => {
  const f = await legacyProfile();
  try {
    const { acquireDashboardWriteLock, dashboardWriteLockOf, migrationLockOf } = await import("../../src/backend/storage/unified-store");
    const writing = acquireDashboardWriteLock(f.profile);
    assert.ok("release" in writing);
    let finished = false;
    const applying = migrate(f, "apply").then((r) => ((finished = true), r));
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(finished, false, "apply waits while the save holds the write lock");
    writing.release();
    assert.equal((await applying).result, "created");
    assert.equal(existsSync(dashboardWriteLockOf(f.profile)), false);
    assert.equal(existsSync(migrationLockOf(f.profile)), false);
  } finally {
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("two acquirers reclaiming a dead holder's lock never both get it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  try {
    const { acquireMigrationLock, migrationLockOf } = await import("../../src/backend/storage/unified-store");
    const file = migrationLockOf(root);
    const deadPid = 999_999;
    await writeFile(file, JSON.stringify({ pid: deadPid }) + "\n");
    const alive = (pid: number) => pid !== deadPid;
    let b: ReturnType<typeof acquireMigrationLock> | undefined;
    let reads = 0;
    const read = (f: string) => {
      reads++;
      const text = readFileSync(f, "utf8");
      // Right after A's last check before removing, B tries to reclaim and acquire.
      if (reads === 2) b = acquireMigrationLock(root, alive);
      return text;
    };
    const a = acquireMigrationLock(root, alive, read);
    assert.ok(b, "B ran inside A's reclaim");
    const holders = [a, b!].filter((l) => "release" in l);
    assert.equal(holders.length, 1, "exactly one acquirer holds the lock");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).pid, process.pid);
    for (const l of holders) (l as { release(): void }).release();
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(`${file}.reclaim`), false, "the reclaim guard is gone");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("apply releases both locks when it cannot create its scratch folder", async () => {
  const f = await legacyProfile();
  const saved = process.env.TMPDIR;
  try {
    const { dashboardWriteLockOf, migrationLockOf } = await import("../../src/backend/storage/unified-store");
    process.env.TMPDIR = path.join(f.root, "missing-tmp");
    await assert.rejects(migrate(f, "apply"), /ENOENT/);
    assert.equal(existsSync(migrationLockOf(f.profile)), false);
    assert.equal(existsSync(dashboardWriteLockOf(f.profile)), false);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
    closeProfileStores();
    await rm(f.root, { recursive: true, force: true });
  }
});

test("the store and its WAL side files are private, also when an older build left them open", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  const workflows = await mkdtemp(path.join(tmpdir(), "reels-workflows-"));
  const file = storeFileOf(root);
  const mode = (name: string) => stat(name).then((s) => s.mode & 0o777);
  try {
    const store = UnifiedStore.open(file, { create: true });
    try {
      // A write keeps -wal/-shm open, so their mode is the one the app leaves behind.
      store.transaction(() => store.writeDashboard({ ...store.dashboard(), projects: [card("a")] }));
      assert.equal(await mode(file), 0o600);
      assert.equal(await mode(`${file}-wal`), 0o600);
      assert.equal(await mode(`${file}-shm`), 0o600);
    } finally {
      store.close();
    }
    // A store an earlier build created with the umask default is tightened on the next open.
    await import("node:fs/promises").then((fs) => fs.chmod(file, 0o644));
    const reopened = UnifiedStore.open(file);
    try {
      assert.equal(await mode(file), 0o600);
    } finally {
      reopened.close();
    }
    // The workflow engine's own files hold the same drafts and answers.
    const runtime = await WorkflowRuntime.open(workflows);
    try {
      assert.equal(await mode(path.join(workflows, "runs.sqlite")), 0o600);
      assert.equal(await mode(path.join(workflows, "checkpoints.sqlite")), 0o600);
    } finally {
      await runtime.close();
    }
  } finally {
    closeProfileStores();
    await rm(root, { recursive: true, force: true });
    await rm(workflows, { recursive: true, force: true });
  }
});

test("a reclaim guard left behind is reported, never removed automatically", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "reels-unified-"));
  try {
    const { acquireMigrationLock, migrationLockOf } = await import("../../src/backend/storage/unified-store");
    const { utimesSync } = await import("node:fs");
    const file = migrationLockOf(root);
    const deadPid = 999_999;
    const alive = (pid: number) => pid !== deadPid;
    await writeFile(file, JSON.stringify({ pid: deadPid }) + "\n");
    // A fresh guard: another reclaimer is working; this acquirer waits and removes nothing.
    await writeFile(`${file}.reclaim`, "123\n");
    const waiting = acquireMigrationLock(root, alive);
    assert.ok("heldBy" in waiting);
    assert.ok(existsSync(`${file}.reclaim`) && existsSync(file));
    // An old guard: reported with its path, and still nothing is removed.
    const old = new Date(Date.now() - 20_000);
    utimesSync(`${file}.reclaim`, old, old);
    assert.throws(() => acquireMigrationLock(root, alive), /LOCK_GUARD_STALE/);
    assert.ok(existsSync(`${file}.reclaim`) && existsSync(file));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
