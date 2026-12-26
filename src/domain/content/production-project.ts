import { publicationChannels } from "./publications";
import { localDate } from "../../shared/lib/format";
import { z } from "zod";
import type { Dashboard, LocalResource, Project } from "./project";

export const editRefSchema = z.strictObject({
  kind: z.enum(["video", "card-news"]),
  id: z.uuid(),
});
export type EditRef = z.infer<typeof editRefSchema>;
export const productionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  edits: z.array(editRefSchema).max(500),
  mergedIds: z.array(z.string().min(1).max(160)).max(500),
  exports: z
    .array(
      z.strictObject({
        id: z.uuid(),
        edit: editRefSchema,
        path: z.string().startsWith("/").max(4096),
        role: z.enum(["draft", "final", "cover"]),
        recordedAt: z.iso.datetime(),
      }),
    )
    .max(2000),
});
export type Production = z.infer<typeof productionSchema>;
export const dashboardRevision = z.iso
  .datetime()
  .describe(
    "Dashboard revision, not a project's updatedAt: dashboard.updatedAt from list_projects, or updatedAt from get_content. Stale revisions are rejected.",
  );
export const mergeProjectsSchema = z.strictObject({
  targetId: z.string().min(1).max(160),
  sourceIds: z.array(z.string().min(1).max(160)).min(1).max(100),
  expectedUpdatedAt: dashboardRevision,
});
export const linkEditSchema = z.strictObject({
  projectId: z.string().min(1).max(160),
  edit: editRefSchema.describe("The saved edit, by kind and id from list_project_edits."),
  expectedUpdatedAt: dashboardRevision,
});
export type MergeProjectsInput = z.infer<typeof mergeProjectsSchema>;
export type LinkEditInput = z.infer<typeof linkEditSchema>;
export const emptyProduction = (): Production => ({
  schemaVersion: 1,
  edits: [],
  mergedIds: [],
  exports: [],
});
export const editKey = (edit: EditRef) => `${edit.kind}:${edit.id}`;
export function editOwner(dashboard: Dashboard, edit: EditRef) {
  return (
    dashboard.projects.find((p) =>
      p.production?.edits.some((e) => editKey(e) === editKey(edit)),
    ) ??
    dashboard.projects.find(
      (p) => p.id === edit.id || p.production?.mergedIds.includes(edit.id),
    )
  );
}
export function attachEdit(project: Project, edit: EditRef): Production {
  const model = project.production ?? emptyProduction();
  return {
    ...model,
    edits: model.edits.some((e) => editKey(e) === editKey(edit))
      ? model.edits
      : [...model.edits, edit],
  };
}
export function recordExports(
  project: Project,
  edit: EditRef,
  outputs: LocalResource[],
  now: string,
  newID: () => string,
): Production {
  const model = attachEdit(project, edit);
  return {
    ...model,
    exports: [
      ...model.exports,
      ...outputs
        .filter(
          (r) =>
            ["draft", "final", "cover"].includes(r.role) &&
            !model.exports.some(
              (e) =>
                e.path === r.path &&
                e.role === r.role &&
                editKey(e.edit) === editKey(edit),
            ),
        )
        .map((r) => ({
          id: newID(),
          edit,
          path: r.path,
          role: r.role as "draft" | "final" | "cover",
          recordedAt: now,
        })),
    ],
  };
}
export interface ExportUpdate {
  /** Title for a project created by this export. */
  title: string;
  /** Kept as published (with its next action) once the project is published. */
  stage: "editing" | "review";
  nextAction: string;
  /** Default basis for a project without one; omitted keeps the field unset. */
  dateBasis?: Project["dateBasis"];
  /** Replace existing resources with the same path and role. */
  resources: LocalResource[];
  /** Outputs recorded in the production export history. */
  exported: LocalResource[];
}
/** Create or update the project that owns an edit after it is rendered or exported. */
export function upsertExportedProject(
  dashboard: Dashboard,
  edit: EditRef,
  update: ExportUpdate,
  now: Date,
  newID: () => string,
): Dashboard {
  const old = editOwner(dashboard, edit);
  // Re-exporting never reopens a closed project: published and done keep their stage and next action.
  const published = old?.stage === "published" || old?.stage === "done";
  const project: Project = {
    ...old,
    id: old?.id ?? edit.id,
    title: old?.title ?? update.title,
    date: old?.date ?? localDate(now),
    ...(update.dateBasis
      ? { dateBasis: old?.dateBasis ?? update.dateBasis }
      : {}),
    stage: published ? old.stage : update.stage,
    nextAction: published ? old.nextAction : update.nextAction,
    publicURL: old?.publicURL ?? "",
    shared: old?.shared ?? false,
    resources: [
      ...(old?.resources ?? []).filter(
        (r) =>
          !update.resources.some((o) => o.path === r.path && o.role === r.role),
      ),
      ...update.resources,
    ],
  };
  const linked = {
    ...project,
    production: recordExports(
      project,
      edit,
      update.exported,
      now.toISOString(),
      newID,
    ),
  };
  return {
    ...dashboard,
    projects: old
      ? dashboard.projects.map((p) => (p.id === linked.id ? linked : p))
      : [...dashboard.projects, linked],
  };
}
export function validateProductionLinks(projects: Project[]) {
  const owners = new Set<string>();
  const aliases = new Map(projects.map((p) => [p.id, p.id]));
  const exportIDs = new Set<string>();
  for (const p of projects) {
    const model = p.production;
    if (!model) continue;
    for (const id of model.mergedIds) {
      if (aliases.has(id))
        throw new Error(
          "PROJECT_ALIAS_CONFLICT: 이미 사용 중인 프로젝트 ID예요.",
        );
      aliases.set(id, p.id);
    }
  }
  for (const p of projects) {
    const model = p.production;
    if (!model) continue;
    for (const edit of model.edits) {
      const key = editKey(edit);
      if (owners.has(key))
        throw new Error(
          "EDIT_ALREADY_LINKED: 편집 구성은 한 프로젝트에만 연결할 수 있어요.",
        );
      owners.add(key);
      if (aliases.has(edit.id) && aliases.get(edit.id) !== p.id)
        throw new Error(
          "EDIT_ALREADY_LINKED: 기존 편집 카드를 먼저 합쳐주세요.",
        );
    }
    for (const output of model.exports) {
      if (
        exportIDs.has(output.id) ||
        !model.edits.some((e) => editKey(e) === editKey(output.edit)) ||
        !p.resources?.some(
          (r) => r.path === output.path && r.role === output.role,
        )
      )
        throw new Error(
          "INVALID_PROJECT_EXPORT: 출력 이력의 편집 구성과 자료 연결을 확인해주세요.",
        );
      exportIDs.add(output.id);
    }
  }
}
export function mergeProjects(
  current: Dashboard,
  targetId: string,
  sourceIds: string[],
): Dashboard {
  const ids = new Set(sourceIds);
  const target = current.projects.find((p) => p.id === targetId);
  const sources = current.projects.filter((p) => ids.has(p.id));
  if (
    !target ||
    ids.has(targetId) ||
    ids.size !== sourceIds.length ||
    sources.length !== ids.size
  )
    throw new Error(
      "INVALID_PROJECT_MERGE: 서로 다른 기존 프로젝트를 선택해주세요.",
    );
  if (sources.some((p) => p.publicURL && p.publicURL !== target.publicURL))
    throw new Error(
      "PROJECT_PUBLICATION_CONFLICT: 게시 링크가 달라요. 게시 정보를 먼저 정리해주세요.",
    );
  const publications = [...(target.publications ?? [])];
  for (const entry of sources.flatMap((p) => p.publications ?? [])) {
    const existing = publications.find((p) => p.channel === entry.channel);
    if (!existing) publications.push(entry);
    else if (entry.status === "published" || entry.url) {
      // A live post never silently replaces another one on the same channel.
      if (
        (existing.status === "published" || existing.url) &&
        (existing.url !== entry.url ||
          existing.status !== entry.status ||
          existing.publishedAt !== entry.publishedAt)
      )
        throw new Error(
          "PROJECT_PUBLICATION_CONFLICT: 같은 채널의 게시 정보가 달라요. 게시 정보를 먼저 정리해주세요.",
        );
      publications[publications.indexOf(existing)] = entry;
    }
  }
  // Pitches (and the user's pick/drop on them) follow the footage into the merged card.
  const pitches = [...(target.pitches ?? []), ...sources.flatMap((p) => p.pitches ?? [])];
  if (new Set(pitches.map((p) => p.id)).size !== pitches.length)
    throw new Error("PITCH_MERGE_CONFLICT: 합칠 카드들의 소재 후보 ID가 겹쳐요. 후보를 먼저 정리해주세요.");
  // Same cap as topic-pitch.ts maxPitchesPerProject (not imported: topic-pitch depends on this module).
  if (pitches.length > 8)
    throw new Error("PITCH_MERGE_CONFLICT: 합치면 소재 후보가 8개를 넘어요. 후보를 먼저 정리해주세요.");
  const boards = [target, ...sources].flatMap(p => p.sourceBoard ? [p.sourceBoard] : []);
  if (boards.length > 1) throw new Error("SOURCE_BOARD_MERGE_CONFLICT: 합칠 카드 중 둘 이상에 소스 보드가 있어요.");
  const model = target.production ?? emptyProduction();
  const outbounds = [target,...sources].flatMap(p => p.outbound ? [p.outbound] : []);
  if (new Set(outbounds.map(o=>o.directory)).size > 1)
    throw new Error("OUTBOUND_MERGE_CONFLICT: 서로 다른 outbound를 가진 프로젝트는 먼저 정리해주세요.");
  const merged: Project = {
    ...target,
    ...(outbounds[0] ? {outbound:outbounds[0]} : {}),
    resources: [...(target.resources ?? [])],
    ...(boards.length ? { sourceBoard: boards[0] } : {}),
    ...(pitches.length ? { pitches } : {}),
    ...(publications.length
      ? {
          publications: publications.sort(
            (a, b) =>
              publicationChannels.indexOf(a.channel) -
              publicationChannels.indexOf(b.channel),
          ),
        }
      : {}),
    production: {
      ...model,
      edits: [...model.edits],
      mergedIds: [...model.mergedIds],
      exports: [...model.exports],
    },
  };
  for (const source of sources) {
    for (const r of source.resources ?? [])
      if (
        !merged.resources!.some(
          (existing) => existing.path === r.path && existing.role === r.role,
        )
      )
        merged.resources!.push(r);
    const child = source.production ?? emptyProduction();
    merged.production!.mergedIds.push(source.id, ...child.mergedIds);
    merged.production!.edits.push(...child.edits);
    merged.production!.exports.push(...child.exports);
    if (source.localNotes)
      merged.localNotes = [
        merged.localNotes,
        `[${source.title}]\n${source.localNotes}`,
      ]
        .filter(Boolean)
        .join("\n\n");
  }
  // Target workflow/title/date/sharing win. The full pre-merge snapshot is backed up by the service.
  return {
    ...current,
    projects: current.projects
      .filter((p) => !ids.has(p.id))
      .map((p) => (p.id === targetId ? merged : p)),
  };
}
