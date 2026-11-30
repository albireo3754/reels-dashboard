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
import {
  acquireDashboardWriteLock,
  acquireMigrationLock,
  ACCEPTED_MISSING_RUNS_META,
  closeProfileStores,
  migrationHolder,
  storeFileOf,
  UnifiedStore,
  unknownProjectFields,
} from "../../shared/lib/store/unified-store";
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
    runsMissing: number;
    forms: number;
    blogReferences: number;
    legacyBlogProjects: number;
  };
  linkFailures: LinkFailure[];
  /** Runs tied to a card by their workspace instead of their own projectId. */
  inferredLinks: { runId: string; projectId: string }[];
  /**
   * Runs listed in runs.sqlite whose engine state (checkpoint) cannot be read. Apply and verify
   * fail while one is not accepted with `--accept-missing-run`.
   */
  missingRuns: { runId: string; reason: string; accepted: boolean }[];
  /** Source fields the store could not keep as written (apply refuses while any is listed). */
  unpreservable: string[];
  /** verify only: differences between the sources and the store. */
  mismatches: string[];
}

export interface MigrateOptions {
  mode: MigrationMode;
  /** App profile folder (holds dashboard.json; gets reels.sqlite). */
  profile: string;
  /** Workflow data folder (runs.sqlite, checkpoints.sqlite). */
  workflowRoot: string;
  /**
   * `--link runId=projectId`: explicit owners for runs that name no existing card. Apply keeps
   * them in the store, and verify reuses them when none are given.
   */
  links?: Record<string, string>;
  /** `--accept-missing-run <runId>`: runs listed without readable engine state that may be left out. */
  acceptMissingRuns?: string[];
  /** Test seams. */
  isAlive?: (pid: number) => boolean;
  now?: () => Date;
}

export class MigrationRefused extends Error {
  constructor(
    readonly code:
      | "APP_RUNNING"
      | "MIGRATION_RUNNING"
      | "STORE_DIVERGED"
      | "STORE_MISSING"
      | "UNKNOWN_LINK"
      | "RUNS_MISSING"
      | "UNPRESERVABLE_FIELDS"
      | "SOURCES_CHANGED",
    message: string,
  ) {
    super(message);
  }
}

const SQLITE_SUFFIXES = ["", "-wal", "-shm"];
const SOURCE_JSON = ["dashboard.json", "blog-results.json", "blog-projects.json"] as const;
const SOURCES_META = "migration_sources";
const LINKS_META = "migration_links";
const ACCEPTED_META = ACCEPTED_MISSING_RUNS_META;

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

/**
 * Running processes that write this profile or its workflow data: the app (its single-instance
 * lock and its MCP socket record) and any workflow server, standalone or embedded (the owner row
 * of runs.sqlite, read from a copy). Stopping the app alone does not stop a standalone server.
 */
async function liveWriters(options: MigrateOptions, scratch: string) {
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
  const runs = await copySqlite(path.join(options.workflowRoot, "runs.sqlite"), await mkdtemp(path.join(scratch, "owner-")));
  if (runs) {
    const db = new (sqlite().DatabaseSync)(runs);
    try {
      const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='owner'").get();
      const owner = table ? (db.prepare("SELECT pid FROM owner WHERE id=1").get() as { pid?: unknown } | undefined) : undefined;
      if (typeof owner?.pid === "number" && alive(owner.pid) && !found.some((f) => f.includes(`pid ${owner.pid})`)))
        found.push(`워크플로 서버(pid ${owner.pid})`);
    } finally {
      db.close();
    }
  }
  return found;
}

function refuseWriters(writers: string[]) {
  if (writers.length)
    throw new MigrationRefused(
      "APP_RUNNING",
      `실행 중인 ${writers.join(", ")}가 이 프로필이나 워크플로 데이터를 쓰고 있어요. 앱과 워크플로 서버(npm run start:server 포함)를 종료한 뒤 다시 실행해주세요.`,
    );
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
  /** dashboard.json as read, before validation (undefined when the file is missing). */
  rawDashboard: unknown;
  /** Run ids listed in runs.sqlite without readable engine state, and why. */
  missingRuns: { runId: string; reason: string }[];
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
  const missingRuns: Sources["missingRuns"] = [];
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
      if (ids.length && !checkpointsFile)
        for (const id of ids) missingRuns.push({ runId: id, reason: "checkpoints.sqlite가 없어요." });
      if (ids.length && checkpointsFile) {
        const { openNodeSqliteSaver } = await import("../workflow/sqlite-checkpointer");
        const saver = openNodeSqliteSaver(checkpointsFile);
        try {
          for (const id of ids) {
            const tuple = await saver.getTuple({ configurable: { thread_id: id, checkpoint_ns: "" } });
            const run = (tuple?.checkpoint.channel_values as { run?: WorkflowRun } | undefined)?.run;
            if (run && run.runId === id) runs.push({ run, at: tuple!.checkpoint.ts });
            else
              missingRuns.push({
                runId: id,
                reason: !tuple
                  ? "checkpoints.sqlite에 이 run의 checkpoint가 없어요."
                  : !run
                    ? "checkpoint에 run 상태가 없어요."
                    : `checkpoint의 run ID가 달라요(${run.runId}).`,
              });
          }
        } finally {
          (saver as unknown as { db: { close(): void } }).db.close();
        }
      }
    } finally {
      db.close();
    }
  }
  hash.update(JSON.stringify(runs)).update(JSON.stringify(forms)).update(JSON.stringify(missingRuns));
  return {
    dashboard,
    rawDashboard: json["dashboard.json"],
    missingRuns,
    blogResults,
    legacyBlogProjects,
    runs,
    forms,
    status,
    digest: hash.digest("hex"),
  };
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

/**
 * Paths of `source` that `kept` does not hold with the same value (`kept` may add fields).
 * Used to prove that every field of a source card survives in the store as written.
 */
export function lostPaths(source: unknown, kept: unknown, at = ""): string[] {
  if (source === null || typeof source !== "object")
    return isDeepStrictEqual(source, kept) ? [] : [at || "(value)"];
  if (Array.isArray(source)) {
    if (!Array.isArray(kept) || kept.length !== source.length) return [at || "(array)"];
    return source.flatMap((v, i) => lostPaths(v, kept[i], `${at}[${i}]`));
  }
  if (kept === null || typeof kept !== "object" || Array.isArray(kept)) return [at || "(object)"];
  return Object.entries(source).flatMap(([key, value]) =>
    key in kept ? lostPaths(value, (kept as Record<string, unknown>)[key], at ? `${at}.${key}` : key) : [at ? `${at}.${key}` : key],
  );
}

const DASHBOARD_KEYS = new Set(["schemaVersion", "projects", "updatedAt"]);

/** The cards as the store will hold them: validated known fields plus every unknown top-level field. */
function preservedDashboard(sources: Sources) {
  const raw = sources.rawDashboard as { projects?: unknown[] } | undefined;
  const projects = sources.dashboard.projects.map((card, i) => ({ ...card, ...unknownProjectFields(raw?.projects?.[i]) }));
  const unpreservable: string[] = [];
  if (raw && typeof raw === "object")
    for (const key of Object.keys(raw)) if (!DASHBOARD_KEYS.has(key)) unpreservable.push(`dashboard.${key}`);
  (raw?.projects ?? []).forEach((card, i) => {
    for (const lost of lostPaths(card, projects[i])) unpreservable.push(`project ${projects[i].id}: ${lost}`);
  });
  return { dashboard: { ...sources.dashboard, projects: projects as Project[] }, unpreservable };
}

interface Plan {
  sources: Sources;
  report: MigrationReport;
  runs: RunRecord[];
  /** Every card with a blog output (registered, posting record or blog run). */
  blogOutputs: string[];
  /** Cards registered as blog projects (a markup manuscript, the old blog-projects.json). */
  registeredBlog: string[];
  dashboard: Dashboard;
  links: Record<string, string>;
  acceptedMissing: string[];
}

async function plan(options: MigrateOptions, scratch: string): Promise<Plan> {
  const sources = await readSources(options, scratch);
  const cards = sources.dashboard.projects;
  const ids = new Set(cards.map((c) => c.id));
  const runIds = new Set(sources.runs.map(({ run }) => run.runId));
  const missingIds = new Set(sources.missingRuns.map((m) => m.runId));
  const links = options.links ?? {};
  for (const [runId, projectId] of Object.entries(links)) {
    if (!runIds.has(runId))
      throw new MigrationRefused(
        "UNKNOWN_LINK",
        `--link ${runId}=${projectId}: run ${runId}이 ${missingIds.has(runId) ? "읽을 수 없는 run이에요" : "원본에 없어요"}. run ID를 확인해주세요.`,
      );
    if (!ids.has(projectId))
      throw new MigrationRefused("UNKNOWN_LINK", `--link ${runId}=${projectId}: 콘텐츠 카드 ${projectId}가 없어요.`);
  }
  const acceptedMissing = [...new Set(options.acceptMissingRuns ?? [])].sort();
  for (const runId of acceptedMissing)
    if (!missingIds.has(runId))
      throw new MigrationRefused("UNKNOWN_LINK", `--accept-missing-run ${runId}: 읽을 수 없는 run 목록에 없는 ID예요.`);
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
    const flag = links[run.runId];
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
  // Cards that are blog projects today (a manuscript, a blog run, the old registry) keep a blog
  // output. A manuscript or the old registry registers it, so it outlives publications and runs.
  const registered = new Set<string>(sources.legacyBlogProjects.filter((id) => ids.has(id)));
  for (const card of cards) if (await linksManuscript(card)) registered.add(card.id);
  const blog = new Set<string>([
    ...registered,
    ...runs.flatMap((r) => (r.projectId && r.channel === "blog" ? [r.projectId] : [])),
    ...cards.filter((c) => c.publications?.some((p) => p.channel === "blog")).map((c) => c.id),
  ]);
  const preserved = preservedDashboard(sources);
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
      runsMissing: sources.missingRuns.length,
      forms: sources.forms.length,
      blogReferences: sources.blogResults.length,
      legacyBlogProjects: sources.legacyBlogProjects.length,
    },
    linkFailures,
    inferredLinks,
    missingRuns: sources.missingRuns.map((m) => ({ ...m, accepted: acceptedMissing.includes(m.runId) })),
    unpreservable: preserved.unpreservable,
    mismatches: [],
  };
  return {
    sources,
    report,
    runs,
    blogOutputs: [...blog].sort(),
    registeredBlog: [...registered].sort(),
    dashboard: preserved.dashboard,
    links,
    acceptedMissing,
  };
}

/** How long apply waits for a dashboard.json save that is writing right now. */
const WRITE_LOCK_WAIT_MS = 30_000;
async function waitForDashboardWriteLock(profile: string, alive: (pid: number) => boolean) {
  const deadline = Date.now() + WRITE_LOCK_WAIT_MS;
  for (;;) {
    const lock = acquireDashboardWriteLock(profile, alive);
    if ("release" in lock) return lock;
    if (Date.now() > deadline)
      throw new MigrationRefused(
        "MIGRATION_RUNNING",
        `dashboard.json 저장(pid ${lock.heldBy})이 끝나지 않아요. 쓰는 프로세스를 종료한 뒤 다시 실행해주세요.`,
      );
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** What blocks writing (apply) or accepting (verify) a store from this plan. */
function blockers(p: Plan): MigrationRefused | undefined {
  const missing = p.report.missingRuns.filter((m) => !m.accepted);
  if (missing.length)
    return new MigrationRefused(
      "RUNS_MISSING",
      `runs.sqlite에 있는 run ${missing.length}건의 상태를 읽을 수 없어요: ${missing
        .map((m) => `${m.runId}(${m.reason})`)
        .join(", ")}. 원본을 복구하거나, 빼도 되는 run이면 --accept-missing-run <runId>로 명시해주세요.`,
    );
  if (p.report.unpreservable.length)
    return new MigrationRefused(
      "UNPRESERVABLE_FIELDS",
      `저장소가 원문 그대로 보존할 수 없는 필드가 있어요: ${p.report.unpreservable.slice(0, 20).join(", ")}. 이 빌드가 아는 형식으로 고친 뒤 다시 실행해주세요.`,
    );
  return undefined;
}

/** Writes the planned state into a new store file. Deterministic: same sources, same bytes. */
function build(file: string, p: Plan) {
  const store = UnifiedStore.open(file, { create: true });
  try {
    const at = p.sources.dashboard.updatedAt;
    store.transaction(() => {
      store.writeDashboard(p.dashboard, undefined, { at });
      for (const id of p.registeredBlog) store.ensureOutput(id, "blog", at, { register: true });
      for (const run of p.runs) store.writeRun(run);
      const form = store.db.prepare("INSERT INTO experience_records(run_id,data) VALUES(?,?)");
      for (const f of p.sources.forms) form.run(f.runId, f.data);
      // A run's workflow forms follow the card the run was tied to (its own, inferred or --link).
      for (const run of p.runs) if (run.projectId) store.alignRunForms(run.runId, run.projectId);
      store.writeBlogReferences(p.sources.blogResults.map((r) => ({ ...r, projectId: null })));
      store.setMeta(SOURCES_META, p.sources.digest);
      if (Object.keys(p.links).length) store.setMeta(LINKS_META, JSON.stringify(sortedRecord(p.links)));
      if (p.acceptedMissing.length) store.setMeta(ACCEPTED_META, JSON.stringify(p.acceptedMissing));
    });
    // Fold the WAL into the main file so the finished store is one self-contained file.
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return store.digest();
  } finally {
    store.close();
  }
}

const sortedRecord = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)));

const TABLE_KEYS: Record<string, string[]> = {
  meta: ["key"],
  projects: ["id"],
  outputs: ["project_id", "channel"],
  workflow_runs: ["id"],
  experience_records: ["run_id"],
  blog_references: ["id"],
};

/** Row-by-row differences between two stores, in both directions, naming the differing columns. */
function tableDiff(actual: UnifiedStore, expected: UnifiedStore) {
  const out: string[] = [];
  for (const [table, keys] of Object.entries(TABLE_KEYS)) {
    const rows = (store: UnifiedStore) =>
      new Map(
        (store.db.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[]).map((row) => [
          keys.map((k) => String(row[k])).join("/"),
          row,
        ]),
      );
    const a = rows(actual), e = rows(expected);
    for (const [key, row] of e) {
      const other = a.get(key);
      if (!other) out.push(`${table} ${key}: missing in store`);
      else {
        const columns = Object.keys(row).filter((c) => !isDeepStrictEqual(row[c], other[c]));
        if (columns.length) out.push(`${table} ${key}: differs (${columns.join(", ")})`);
      }
    }
    for (const key of a.keys()) if (!e.has(key)) out.push(`${table} ${key}: only in store`);
  }
  return out;
}

/** What differs between the sources and an existing store. */
function compare(store: UnifiedStore, p: Plan, expected: UnifiedStore) {
  const out: string[] = [];
  // Every source field, unknown ones included, must be in the stored card as written.
  const raw = (p.sources.rawDashboard as { projects?: { id?: unknown }[] } | undefined)?.projects ?? [];
  const storedRaw = new Map(store.storedDashboard().projects.map((c) => [String(c.id), c]));
  for (const card of raw) {
    const kept = storedRaw.get(String(card.id));
    if (kept) for (const lost of lostPaths(card, kept)) out.push(`project ${String(card.id)}: source field ${lost} not kept`);
  }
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
  for (const id of blog) if (!p.blogOutputs.includes(id)) out.push(`blog output ${id}: only in store`);
  for (const run of p.runs) {
    const other = store.run(run.runId);
    if (!other) out.push(`run ${run.runId}: missing in store`);
    else if (other.projectId !== run.projectId) out.push(`run ${run.runId}: card ${other.projectId ?? "-"} in store, ${run.projectId ?? "-"} planned`);
  }
  const refs = store.blogReferences().map(({ id, directory }) => ({ id, directory }));
  if (!isDeepStrictEqual(refs, p.sources.blogResults)) out.push("blog references differ");
  // Then every stored row and field, both ways, against a store built from the sources now.
  // (The source hash in migration_sources is checked separately by the caller.)
  for (const diff of tableDiff(store, expected))
    if (!diff.startsWith(`meta ${SOURCES_META}:`) && !out.includes(diff)) out.push(diff);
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
  // A SQLite file is restored with its WAL side files, so the manifest names those too.
  for (const name of ["runs.sqlite", "checkpoints.sqlite"]) {
    const copied = await copySqlite(path.join(options.workflowRoot, name), path.join(dir, "workflows"));
    if (!copied) continue;
    for (const suffix of SQLITE_SUFFIXES)
      if (existsSync(copied + suffix)) files[`workflows/${name}${suffix}`] = await sha(copied + suffix);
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
 *
 * Every mode refuses while the app or a workflow server writes the profile. Apply holds the
 * profile's migration lock (the workflow server refuses to start under it) and checks the
 * writers and the sources again right before the store is put in place.
 */
export async function migrateStore(options: MigrateOptions): Promise<MigrationReport> {
  const alive = options.isAlive ?? processAlive;
  const holder = migrationHolder(options.profile, alive);
  if (holder !== undefined)
    throw new MigrationRefused("MIGRATION_RUNNING", `다른 마이그레이션(pid ${holder})이 진행 중이에요. 끝난 뒤 다시 실행해주세요.`);
  const lock = options.mode === "apply" ? acquireMigrationLock(options.profile, alive) : undefined;
  if (lock && "heldBy" in lock)
    throw new MigrationRefused("MIGRATION_RUNNING", `다른 마이그레이션(pid ${lock.heldBy})이 진행 중이에요. 끝난 뒤 다시 실행해주세요.`);
  // With the migration lock held no new dashboard.json save starts; one already writing finishes
  // and lets go. Holding the write lock too keeps dashboard.json still until the store is in place.
  let writeLock: { release(): void } | undefined;
  if (lock) {
    try {
      writeLock = await waitForDashboardWriteLock(options.profile, alive);
    } catch (error) {
      lock.release();
      throw error;
    }
  }
  const file = storeFileOf(options.profile);
  let scratch: string | undefined;
  try {
    scratch = await mkdtemp(path.join(os.tmpdir(), "reels-store-migrate-"));
    refuseWriters(await liveWriters(options, scratch));
    if (options.mode === "verify") {
      if (!existsSync(file))
        throw new MigrationRefused("STORE_MISSING", `${file}이 없어요. 먼저 --apply를 실행해주세요.`);
      const store = UnifiedStore.open(file);
      try {
        // Verify reproduces apply's choices: its --link owners and accepted missing runs.
        const stored = <T>(key: string, fallback: T): T => {
          const value = store.meta(key);
          return value === undefined ? fallback : (JSON.parse(value) as T);
        };
        const p = await plan(
          {
            ...options,
            links: Object.keys(options.links ?? {}).length ? options.links : stored(LINKS_META, {}),
            acceptMissingRuns: options.acceptMissingRuns?.length ? options.acceptMissingRuns : stored(ACCEPTED_META, []),
          },
          path.join(scratch, "sources"),
        );
        const blocked = blockers(p);
        if (blocked) p.report.mismatches.push(blocked.message);
        const expectedFile = path.join(scratch, `expected-${STORE_FILE}`);
        build(expectedFile, p);
        const expected = UnifiedStore.open(expectedFile);
        try {
          p.report.mismatches.push(...compare(store, p, expected));
        } finally {
          expected.close();
        }
        if (store.meta(SOURCES_META) !== p.sources.digest)
          p.report.mismatches.push("sources changed since the store was created (migration_sources differs)");
        p.report.result = p.report.mismatches.length ? "mismatch" : "verified";
        return p.report;
      } finally {
        store.close();
      }
    }
    const p = await plan(options, path.join(scratch, "sources"));
    if (options.mode === "dry-run") return p.report;
    const blocked = blockers(p);
    if (blocked) throw blocked;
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
    // Last check before the switch: nobody started writing, and the sources are what was built.
    refuseWriters(await liveWriters(options, scratch));
    const again = await readSources(options, await mkdtemp(path.join(scratch, "recheck-")));
    if (again.digest !== p.sources.digest)
      throw new MigrationRefused("SOURCES_CHANGED", "마이그레이션 중에 원본이 바뀌었어요. 쓰는 프로세스를 모두 종료한 뒤 다시 실행해주세요.");
    const staged = `${file}.migrating`;
    await rm(staged, { force: true });
    await copyFile(built, staged);
    await rename(staged, file);
    p.report.result = "created";
    await stat(file);
    return p.report;
  } finally {
    writeLock?.release();
    if (lock && "release" in lock) lock.release();
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}
