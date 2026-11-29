import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, open, readFile, readlink, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { sqlite } from "../../shared/lib/store/sqlite";
import { z } from "zod";
import type { Dashboard, Project } from "../../shared/contracts";
import { emptyDashboard } from "../../shared/contracts";
import { validateDashboard } from "../../shared/data";
import { errorMessage } from "../../shared/lib/errors";
import { processAlive } from "../../shared/lib/autopilot-store";
import { closeProfileStores, storeFileOf, UnifiedStore } from "../../shared/lib/store/unified-store";
import { STORE_FILE } from "../../shared/lib/store/schema";
import { outputChannelOfRun, runFactsOf, type RunRecord } from "../../shared/project-progress";
import type { WorkflowRun } from "../../shared/workflow";

export type MigrationMode = "dry-run" | "apply" | "verify";

/** Why a record could not be tied to a card. */
export interface LinkFailure {
  kind: "run" | "form" | "blog-reference" | "legacy-blog-project";
  id: string;
  /** The project id the record named, if any. */
  projectId: string | null;
  reason: string;
}

export interface MigrationReport {
  mode: MigrationMode;
  storeFile: string;
  /** `created`: a new store; `unchanged`: an earlier apply already wrote exactly this. */
  result: "planned" | "created" | "unchanged" | "verified" | "mismatch";
  backup: string | null;
  sources: Record<string, "read" | "missing">;
  counts: {
    projects: number;
    publications: number;
    outputs: number;
    blogProjects: number;
    runs: number;
    runsLinked: number;
    runsInferred: number;
    runsLinkedByFlag: number;
    runsUnlinked: number;
    forms: number;
    blogReferences: number;
    legacyBlogProjects: number;
  };
  linkFailures: LinkFailure[];
  /** Runs tied to a card by their workspace instead of their own projectId. */
  inferredLinks: { runId: string; projectId: string }[];
  /** verify only: differences between the sources and the store. */
  mismatches: string[];
}

export interface MigrateOptions {
  mode: MigrationMode;
  /** App profile folder (holds dashboard.json; gets reels.sqlite). */
  profile: string;
  /** Workflow data folder (runs.sqlite, checkpoints.sqlite). */
  workflowRoot: string;
  /** `--link runId=projectId`: explicit owners for runs that name no existing card. */
  links?: Record<string, string>;
  /** Test seams. */
  isAlive?: (pid: number) => boolean;
  now?: () => Date;
}

export class MigrationRefused extends Error {
  constructor(
    readonly code: "APP_RUNNING" | "STORE_DIVERGED" | "STORE_MISSING" | "UNKNOWN_LINK",
    message: string,
  ) {
    super(message);
  }
}

const SQLITE_SUFFIXES = ["", "-wal", "-shm"];
const SOURCE_JSON = ["dashboard.json", "blog-results.json", "blog-projects.json"] as const;
const SOURCES_META = "migration_sources";

const blogResultsSchema = z.array(z.strictObject({ id: z.string(), directory: z.string().startsWith("/") })).max(100);
const legacyBlogProjectsSchema = z.object({ projects: z.array(z.object({ id: z.string() }).passthrough()) }).passthrough();

const readJson = async (file: string) => {
  try {
    return JSON.parse(await readFile(file, "utf8")) as unknown;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`${file}: ${errorMessage(error)}`);
  }
};

/** Running processes that write this profile or its workflow data. */
async function liveWriters(options: MigrateOptions) {
  const alive = options.isAlive ?? processAlive;
  const found: string[] = [];
  // Electron's single-instance lock: a symlink whose target ends in "-<pid>".
  const lock = await readlink(path.join(options.profile, "SingletonLock")).catch(() => undefined);
  const lockPid = Number(lock?.match(/-(\d+)$/)?.[1]);
  if (lockPid && alive(lockPid)) found.push(`앱(pid ${lockPid})`);
  const connection = (await readJson(path.join(options.profile, "agent", "connection.json")).catch(() => undefined)) as
    | { pid?: unknown }
    | undefined;
  if (typeof connection?.pid === "number" && alive(connection.pid) && connection.pid !== lockPid)
    found.push(`앱 MCP(pid ${connection.pid})`);
  return found;
}

/** Copies a SQLite file with its WAL side files, so the original is never opened. */
async function copySqlite(file: string, into: string) {
  if (!existsSync(file)) return undefined;
  await mkdir(into, { recursive: true, mode: 0o700 });
  const target = path.join(into, path.basename(file));
  for (const suffix of SQLITE_SUFFIXES)
    if (existsSync(file + suffix)) await copyFile(file + suffix, target + suffix);
  return target;
}

interface Sources {
  dashboard: Dashboard;
  blogResults: z.infer<typeof blogResultsSchema>;
  legacyBlogProjects: string[];
  runs: { run: WorkflowRun; at: string }[];
  forms: { runId: string; data: string }[];
  status: Record<string, "read" | "missing">;
  digest: string;
}

/** Reads every legacy source. SQLite files are read from copies under `scratch`. */
async function readSources(options: MigrateOptions, scratch: string): Promise<Sources> {
  const status: Record<string, "read" | "missing"> = {};
  const hash = createHash("sha256");
  const json: Record<string, unknown> = {};
  for (const name of SOURCE_JSON) {
    const file = path.join(options.profile, name);
    const value = await readJson(file);
    status[name] = value === undefined ? "missing" : "read";
    if (value !== undefined) hash.update(name).update(await readFile(file));
    json[name] = value;
  }
  const dashboard =
    json["dashboard.json"] === undefined
      ? { ...emptyDashboard(), updatedAt: "1970-01-01T00:00:00.000Z" }
      : validateDashboard(json["dashboard.json"]);
  const blogResults = json["blog-results.json"] === undefined ? [] : blogResultsSchema.parse(json["blog-results.json"]);
  const legacyBlogProjects =
    json["blog-projects.json"] === undefined
      ? []
      : legacyBlogProjectsSchema.parse(json["blog-projects.json"]).projects.map((p) => p.id);

  const runs: Sources["runs"] = [];
  const forms: Sources["forms"] = [];
  const runsFile = await copySqlite(path.join(options.workflowRoot, "runs.sqlite"), scratch);
  const checkpointsFile = await copySqlite(path.join(options.workflowRoot, "checkpoints.sqlite"), scratch);
  status["workflows/runs.sqlite"] = runsFile ? "read" : "missing";
  status["workflows/checkpoints.sqlite"] = checkpointsFile ? "read" : "missing";
  if (runsFile) {
    const db = new (sqlite().DatabaseSync)(runsFile);
    try {
      const has = (table: string) =>
        !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
      const ids = has("runs")
        ? (db.prepare("SELECT id FROM runs ORDER BY rowid").all() as { id: string }[]).map((r) => r.id)
        : [];
      if (has("experience_records"))
        for (const row of db.prepare("SELECT run_id, data FROM experience_records ORDER BY run_id").all() as {
          run_id: string;
          data: string;
        }[])
          forms.push({ runId: row.run_id, data: row.data });
      if (ids.length && checkpointsFile) {
        const { openNodeSqliteSaver } = await import("../workflow/sqlite-checkpointer");
        const saver = openNodeSqliteSaver(checkpointsFile);
        try {
          for (const id of ids) {
            const tuple = await saver.getTuple({ configurable: { thread_id: id, checkpoint_ns: "" } });
            const run = (tuple?.checkpoint.channel_values as { run?: WorkflowRun } | undefined)?.run;
            if (run) runs.push({ run, at: tuple!.checkpoint.ts });
          }
        } finally {
          (saver as unknown as { db: { close(): void } }).db.close();
        }
      }
    } finally {
      db.close();
    }
  }
  hash.update(JSON.stringify(runs)).update(JSON.stringify(forms));
  return { dashboard, blogResults, legacyBlogProjects, runs, forms, status, digest: hash.digest("hex") };
}

/**
 * Whether a card links a blog-markup manuscript (a `.md` document whose frontmatter says
 * `markup: 1`): the pre-store rule for a blog project, so those cards keep a blog output.
 * Reads only the first bytes, like desktop/blog-projects.ts, without its YAML parser.
 */
async function linksManuscript(card: Project) {
  for (const r of card.resources ?? []) {
    if (r.role !== "document" || !/\.md$/i.test(r.path) || !path.isAbsolute(r.path)) continue;
    const handle = await open(r.path, "r").catch(() => undefined);
    if (!handle) continue;
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0).catch(() => ({ bytesRead: 0 }));
      const header = buffer.subarray(0, bytesRead).toString("utf8").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
      if (header && /^markup:\s*1\s*$/m.test(header[1])) return true;
    } finally {
      await handle.close();
    }
  }
  return false;
}

/** The cards a run's workspace points at: resources inside it, or a folder resource holding it. */
/**
 * Real, NFC-normalized path: the runtime stores the realpath of a workspace (on macOS /var is
 * /private/var, and Finder names can be NFD), while card resources keep the path as linked.
 */
const canonical = async (file: string) =>
  (await realpath(file).catch(() => path.resolve(file))).normalize("NFC");

type CardPaths = { card: Project; paths: { role: string; path: string }[] };
const cardPathsOf = (cards: readonly Project[]): Promise<CardPaths[]> =>
  Promise.all(
    cards.map(async (card) => ({
      card,
      paths: await Promise.all((card.resources ?? []).map(async (r) => ({ role: r.role, path: await canonical(r.path) }))),
    })),
  );

function workspaceOwners(cards: readonly CardPaths[], workspace: string) {
  const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);
  return cards
    .filter(({ paths }) => paths.some((r) => inside(r.path, workspace) || (r.role === "folder" && inside(workspace, r.path))))
    .map(({ card }) => card);
}

interface Plan {
  sources: Sources;
  report: MigrationReport;
  runs: RunRecord[];
  blogOutputs: string[];
}

async function plan(options: MigrateOptions, scratch: string): Promise<Plan> {
  const sources = await readSources(options, scratch);
  const cards = sources.dashboard.projects;
  const ids = new Set(cards.map((c) => c.id));
  for (const [runId, projectId] of Object.entries(options.links ?? {}))
    if (!ids.has(projectId))
      throw new MigrationRefused("UNKNOWN_LINK", `--link ${runId}=${projectId}: 콘텐츠 카드 ${projectId}가 없어요.`);
  const linkFailures: LinkFailure[] = [];
  const inferredLinks: MigrationReport["inferredLinks"] = [];
  let linked = 0, inferred = 0, byFlag = 0;
  const cardPaths = await cardPathsOf(cards);
  const workspaces = new Map(
    await Promise.all(sources.runs.map(async ({ run }) => [run.runId, await canonical(run.workspace)] as const)),
  );
  const runs = sources.runs.map(({ run, at }): RunRecord => {
    const named = run.projectId?.trim() || null;
    let projectId: string | null = null;
    const flag = options.links?.[run.runId];
    if (flag) (projectId = flag), byFlag++;
    else if (named && ids.has(named)) (projectId = named), linked++;
    else {
      const owners = workspaceOwners(cardPaths, workspaces.get(run.runId)!);
      if (owners.length === 1) {
        projectId = owners[0].id;
        inferred++;
        inferredLinks.push({ runId: run.runId, projectId });
      } else
        linkFailures.push({
          kind: "run",
          id: run.runId,
          projectId: named,
          reason: named
            ? `projectId ${named}인 콘텐츠 카드가 없어요.`
            : owners.length > 1
              ? `projectId가 비어 있고 작업공간을 가진 카드가 여러 개예요: ${owners.map((o) => o.id).join(", ")}`
              : "projectId가 비어 있고 작업공간으로 찾을 카드가 없어요.",
        });
    }
    const createdAt = run.history[0]?.at && run.history[0].at < at ? run.history[0].at : at;
    return {
      ...runFactsOf(run),
      projectId,
      channel: projectId ? outputChannelOfRun(run) : null,
      origin: "migration",
      createdAt,
      updatedAt: at,
    };
  });
  for (const form of sources.forms) {
    const projectId = (JSON.parse(form.data) as { projectId?: unknown }).projectId;
    if (typeof projectId === "string" && projectId && !ids.has(projectId))
      linkFailures.push({ kind: "form", id: form.runId, projectId, reason: `projectId ${projectId}인 콘텐츠 카드가 없어요.` });
  }
  for (const id of sources.legacyBlogProjects)
    if (!ids.has(id))
      linkFailures.push({
        kind: "legacy-blog-project",
        id,
        projectId: id,
        reason: "이전 blog-projects.json의 프로젝트와 같은 ID의 카드가 없어요(읽지 않는 파일이라 옮기지 않아요).",
      });
  // Cards that are blog projects today (a manuscript, a blog run, the old registry) keep a blog output.
  const blog = new Set<string>([
    ...sources.legacyBlogProjects.filter((id) => ids.has(id)),
    ...runs.flatMap((r) => (r.projectId && r.channel === "blog" ? [r.projectId] : [])),
  ]);
  for (const card of cards) {
    if (card.publications?.some((p) => p.channel === "blog")) blog.add(card.id);
    else if (await linksManuscript(card)) blog.add(card.id);
  }
  const publications = cards.reduce((n, c) => n + (c.publications?.length ?? 0), 0);
  const outputKeys = new Set([
    ...cards.flatMap((c) => (c.publications ?? []).map((p) => `${c.id}\u0000${p.channel}`)),
    ...[...blog].map((id) => `${id}\u0000blog`),
    ...runs.flatMap((r) => (r.projectId ? [`${r.projectId}\u0000${r.channel}`] : [])),
  ]);
  const report: MigrationReport = {
    mode: options.mode,
    storeFile: storeFileOf(options.profile),
    result: "planned",
    backup: null,
    sources: sources.status,
    counts: {
      projects: cards.length,
      publications,
      outputs: outputKeys.size,
      blogProjects: blog.size,
      runs: runs.length,
      runsLinked: linked,
      runsInferred: inferred,
      runsLinkedByFlag: byFlag,
      runsUnlinked: runs.filter((r) => !r.projectId).length,
      forms: sources.forms.length,
      blogReferences: sources.blogResults.length,
      legacyBlogProjects: sources.legacyBlogProjects.length,
    },
    linkFailures,
    inferredLinks,
    mismatches: [],
  };
  return { sources, report, runs, blogOutputs: [...blog].sort() };
}

/** Writes the planned state into a new store file. Deterministic: same sources, same bytes. */
function build(file: string, p: Plan) {
  const store = UnifiedStore.open(file, { create: true });
  try {
    const at = p.sources.dashboard.updatedAt;
    store.transaction(() => {
      store.writeDashboard(p.sources.dashboard, undefined, { at });
      for (const id of p.blogOutputs) store.ensureOutput(id, "blog", at);
      for (const run of p.runs) store.writeRun(run);
      const form = store.db.prepare("INSERT INTO experience_records(run_id,data) VALUES(?,?)");
      for (const f of p.sources.forms) form.run(f.runId, f.data);
      store.writeBlogReferences(p.sources.blogResults.map((r) => ({ ...r, projectId: null })));
      store.setMeta(SOURCES_META, p.sources.digest);
    });
    // Fold the WAL into the main file so the finished store is one self-contained file.
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return store.digest();
  } finally {
    store.close();
  }
}

/** What differs between the sources and an existing store. */
function compare(store: UnifiedStore, p: Plan) {
  const out: string[] = [];
  const dashboard = store.dashboard();
  const legacy = p.sources.dashboard;
  if (dashboard.updatedAt !== legacy.updatedAt)
    out.push(`dashboard updatedAt: store ${dashboard.updatedAt}, source ${legacy.updatedAt}`);
  const stored = new Map(dashboard.projects.map((c) => [c.id, c]));
  for (const card of legacy.projects) {
    const other = stored.get(card.id);
    if (!other) out.push(`project ${card.id}: missing in store`);
    else if (!isDeepStrictEqual(other, card)) out.push(`project ${card.id}: differs`);
  }
  for (const id of stored.keys())
    if (!legacy.projects.some((c) => c.id === id)) out.push(`project ${id}: only in store`);
  if (dashboard.projects.map((c) => c.id).join("\n") !== legacy.projects.map((c) => c.id).join("\n"))
    out.push("project order differs");
  const blog = store.blogProjectIds();
  for (const id of p.blogOutputs) if (!blog.has(id)) out.push(`blog output ${id}: missing in store`);
  for (const run of p.runs) {
    const other = store.run(run.runId);
    if (!other) out.push(`run ${run.runId}: missing in store`);
    else if (other.projectId !== run.projectId) out.push(`run ${run.runId}: card ${other.projectId ?? "-"} in store, ${run.projectId ?? "-"} planned`);
  }
  const forms = new Map(
    (store.db.prepare("SELECT run_id, data FROM experience_records").all() as { run_id: string; data: string }[]).map(
      (r) => [r.run_id, r.data],
    ),
  );
  for (const f of p.sources.forms) {
    if (!forms.has(f.runId)) out.push(`form ${f.runId}: missing in store`);
    else if (forms.get(f.runId) !== f.data) out.push(`form ${f.runId}: differs`);
  }
  const refs = store.blogReferences().map(({ id, directory }) => ({ id, directory }));
  if (!isDeepStrictEqual(refs, p.sources.blogResults)) out.push("blog references differ");
  return out;
}

async function backup(options: MigrateOptions, now: Date) {
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const dir = path.join(options.profile, "store-backups", stamp);
  await mkdir(path.join(dir, "workflows"), { recursive: true, mode: 0o700 });
  const files: Record<string, string> = {};
  const sha = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");
  for (const name of [...SOURCE_JSON, "blog-comments.json"]) {
    const file = path.join(options.profile, name);
    if (!existsSync(file)) continue;
    await copyFile(file, path.join(dir, name));
    files[name] = await sha(file);
  }
  for (const name of ["runs.sqlite", "checkpoints.sqlite"]) {
    const copied = await copySqlite(path.join(options.workflowRoot, name), path.join(dir, "workflows"));
    if (copied) files[`workflows/${name}`] = await sha(copied);
  }
  await writeFile(
    path.join(dir, "manifest.json"),
    JSON.stringify({ version: 1, createdAt: now.toISOString(), workflowRoot: options.workflowRoot, files }, null, 2) + "\n",
    { mode: 0o600 },
  );
  return dir;
}

/**
 * `reels store migrate`. dry-run reads and reports (it writes nothing in the profile or the
 * workflow folder); apply backs the sources up, then creates reels.sqlite from them; verify
 * compares an existing store with the sources. The sources are never changed or removed.
 */
export async function migrateStore(options: MigrateOptions): Promise<MigrationReport> {
  const writers = await liveWriters(options);
  if (writers.length)
    throw new MigrationRefused(
      "APP_RUNNING",
      `실행 중인 ${writers.join(", ")}가 이 프로필을 쓰고 있어요. 앱(과 워크플로 서버)을 종료한 뒤 다시 실행해주세요.`,
    );
  const file = storeFileOf(options.profile);
  const scratch = await mkdtemp(path.join(os.tmpdir(), "reels-store-migrate-"));
  try {
    const p = await plan(options, scratch);
    if (options.mode === "dry-run") return p.report;
    if (options.mode === "verify") {
      if (!existsSync(file))
        throw new MigrationRefused("STORE_MISSING", `${file}이 없어요. 먼저 --apply를 실행해주세요.`);
      const store = UnifiedStore.open(file);
      try {
        p.report.mismatches = compare(store, p);
        if (store.meta(SOURCES_META) !== p.sources.digest)
          p.report.mismatches.push("sources changed since the store was created (migration_sources differs)");
      } finally {
        store.close();
      }
      p.report.result = p.report.mismatches.length ? "mismatch" : "verified";
      return p.report;
    }
    // apply: build into the scratch folder, then either install it or compare with the existing store.
    const built = path.join(scratch, STORE_FILE);
    const digest = build(built, p);
    if (existsSync(file)) {
      closeProfileStores();
      const store = UnifiedStore.open(file);
      let same: boolean;
      try {
        same = store.digest() === digest;
      } finally {
        store.close();
      }
      if (!same)
        throw new MigrationRefused(
          "STORE_DIVERGED",
          `${file}이 이미 있고 원본에서 만든 결과와 달라요. 이미 저장소가 정본이므로 덮어쓰지 않아요. --verify로 차이를 확인하세요.`,
        );
      p.report.result = "unchanged";
      return p.report;
    }
    p.report.backup = await backup(options, (options.now ?? (() => new Date()))());
    const staged = `${file}.migrating`;
    await rm(staged, { force: true });
    await copyFile(built, staged);
    await rename(staged, file);
    p.report.result = "created";
    await stat(file);
    return p.report;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
