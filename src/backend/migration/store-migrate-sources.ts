import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, open, readFile, readlink, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Dashboard, Project } from "../../domain/content/project";
import { emptyDashboard } from "../../domain/content/project";
import { validateDashboard } from "../../domain/content/data";
import { processAlive } from "../../shared/lib/autopilot-store";
import { errorMessage } from "../../shared/lib/errors";
import { sqlite } from "../storage/sqlite";
import { unknownProjectFields } from "../storage/unified-store";
import type { WorkflowRun } from "../../domain/workflow/workflow";
import { type MigrateOptions, MigrationRefused, SOURCE_JSON, SQLITE_SUFFIXES } from "./store-migrate-types";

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
export async function liveWriters(options: MigrateOptions, scratch: string) {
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

export function refuseWriters(writers: string[]) {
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

export interface Sources {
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
export async function readSources(options: MigrateOptions, scratch: string): Promise<Sources> {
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
        const { openNodeSqliteSaver } = await import("../../app/workflow/sqlite-checkpointer");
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
export async function linksManuscript(card: Project) {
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

/**
 * Real, NFC-normalized path: the runtime stores the realpath of a workspace (on macOS /var is
 * /private/var, and Finder names can be NFD), while card resources keep the path as linked.
 */
export const canonical = async (file: string) =>
  (await realpath(file).catch(() => path.resolve(file))).normalize("NFC");

export type CardPaths = { card: Project; paths: { role: string; path: string }[] };
export const cardPathsOf = (cards: readonly Project[]): Promise<CardPaths[]> =>
  Promise.all(
    cards.map(async (card) => ({
      card,
      paths: await Promise.all((card.resources ?? []).map(async (r) => ({ role: r.role, path: await canonical(r.path) }))),
    })),
  );

/** The cards a run's workspace points at: resources inside it, or a folder resource holding it. */
export function workspaceOwners(cards: readonly CardPaths[], workspace: string) {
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
export function preservedDashboard(sources: Sources) {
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

export async function backup(options: MigrateOptions, now: Date) {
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
