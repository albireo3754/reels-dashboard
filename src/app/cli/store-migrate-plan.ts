import { isDeepStrictEqual } from "node:util";
import type { Dashboard } from "../../domain/content/project";
import { storeFileOf, UnifiedStore } from "../../shared/lib/store/unified-store";
import { outputChannelOfRun, runFactsOf, type RunRecord } from "../../shared/project-progress";
import {
  canonical,
  cardPathsOf,
  linksManuscript,
  lostPaths,
  preservedDashboard,
  readSources,
  type Sources,
  workspaceOwners,
} from "./store-migrate-sources";
import {
  ACCEPTED_META,
  type LinkFailure,
  LINKS_META,
  type MigrateOptions,
  type MigrationReport,
  MigrationRefused,
  SOURCES_META,
} from "./store-migrate-types";

export interface Plan {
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

export async function plan(options: MigrateOptions, scratch: string): Promise<Plan> {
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

/** What blocks writing (apply) or accepting (verify) a store from this plan. */
export function blockers(p: Plan): MigrationRefused | undefined {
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
export function build(file: string, p: Plan) {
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
export function compare(store: UnifiedStore, p: Plan, expected: UnifiedStore) {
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
