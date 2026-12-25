import {
  productionSchema,
  validateProductionLinks,
} from "./production-project";
import { localResourcesSchema, projectPrioritySchema } from "./local-resources";
import { outboundSchema } from "../domain/content/outbound";
import { publicationsSchema } from "./publications";
import { sourceBoardSchema } from "./source-board";
import { topicPitchesSchema } from "./topic-pitch";
import {
  projectDateBases,
  projectKinds,
  projectStages,
  type Dashboard,
  type Project,
  type Snapshot,
} from "../domain/content/project";
const stages = new Set<string>(projectStages);
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
function text(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max)
    throw new Error("Invalid dashboard text");
  return value;
}
/**
 * Card fields this build understands. `validateDashboard` keeps only these; storage that must
 * not lose data (the unified store) keeps any other top-level field as written.
 */
export const knownProjectKeys: ReadonlySet<string> = new Set([
  "id", "kind", "priority", "outbound", "production", "title", "date", "stage", "nextAction",
  "publicURL", "shared", "resources", "localNotes", "publications", "sourceBoard", "pitches", "dateBasis",
]);
export function validateDashboard(value: unknown): Dashboard {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.projects) ||
    value.projects.length > 10000
  )
    throw new Error("Unsupported dashboard schema");
  const seen = new Set<string>();
  const projects: Project[] = value.projects.map((p: unknown) => {
    if (
      !record(p) ||
      !stages.has(String(p.stage)) ||
      typeof p.shared !== "boolean"
    )
      throw new Error("Invalid project");
    const id = text(p.id, 160);
    if (!id || seen.has(id)) throw new Error("Duplicate or empty project ID");
    seen.add(id);
    const publicURL = text(p.publicURL, 2048);
    if (publicURL) {
      const u = new URL(publicURL);
      if (!["https:", "http:"].includes(u.protocol) || u.username || u.password)
        throw new Error("Public link must be HTTP(S)");
    }
    const date = text(p.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
      throw new Error("Invalid project date");
    if (p.kind !== undefined && !(projectKinds as readonly unknown[]).includes(p.kind))
      throw new Error("Invalid project kind");
    if (p.priority !== undefined && !projectPrioritySchema.safeParse(p.priority).success)
      throw new Error("Invalid project priority");
    return {
      id,
      ...(p.kind !== undefined ? { kind: p.kind as Project["kind"] } : {}),
      ...(p.priority !== undefined ? { priority: p.priority as number } : {}),
      ...(p.outbound !== undefined ? { outbound: outboundSchema.parse(p.outbound) } : {}),
      ...(p.production !== undefined
        ? { production: productionSchema.parse(p.production) }
        : {}),
      title: text(p.title, 500),
      date,
      stage: p.stage as Project["stage"],
      nextAction: text(p.nextAction, 2000),
      publicURL,
      shared: p.shared,
      ...(p.resources !== undefined
        ? { resources: localResourcesSchema.parse(p.resources) }
        : {}),
      ...(p.localNotes !== undefined
        ? { localNotes: text(p.localNotes, 4000) }
        : {}),
      ...(p.publications !== undefined
        ? { publications: publicationsSchema.parse(p.publications) }
        : {}),
      ...(p.sourceBoard !== undefined ? { sourceBoard: sourceBoardSchema.parse(p.sourceBoard) } : {}),
      ...(p.pitches !== undefined
        ? { pitches: topicPitchesSchema.parse(p.pitches) }
        : {}),
      ...(p.dateBasis !== undefined
        ? {
            dateBasis: (() => {
              if (!(projectDateBases as readonly string[]).includes(String(p.dateBasis)))
                throw new Error("Invalid date basis");
              return p.dateBasis as Project["dateBasis"];
            })(),
          }
        : {}),
    };
  });
  validateProductionLinks(projects);
  const outbound = projects.flatMap(p => p.outbound ? [p.outbound.directory.normalize("NFC").toLowerCase().replace(/\/+$/, "")] : []);
  for (let i=0; i<outbound.length; i++) for (let j=i+1; j<outbound.length; j++)
    if (outbound[i] === outbound[j] || outbound[i].startsWith(outbound[j]+"/") || outbound[j].startsWith(outbound[i]+"/"))
      throw new Error("OUTBOUND_CONFLICT: 프로젝트 outbound 폴더가 겹쳐요.");
  const updatedAt = text(value.updatedAt, 40);
  if (!Number.isFinite(Date.parse(updatedAt)))
    throw new Error("Invalid update time");
  return { schemaVersion: 1, projects, updatedAt };
}
export function toSnapshot(
  value: Dashboard,
  now = new Date().toISOString(),
): Snapshot {
  const valid = validateDashboard(value);
  return {
    schemaVersion: 1,
    generatedAt: now,
    projects: valid.projects
      .filter((p) => p.shared)
      .map(({ id, title, date, stage, nextAction, publicURL }) => ({
        id,
        title,
        date,
        stage,
        nextAction,
        publicURL,
      })),
  };
}
export function fromSnapshot(value: unknown): Dashboard {
  if (
    !record(value) ||
    value.schemaVersion !== 1 ||
    typeof value.generatedAt !== "string" ||
    !Array.isArray(value.projects)
  )
    throw new Error("Unsupported snapshot schema");
  return validateDashboard({
    schemaVersion: 1,
    updatedAt: value.generatedAt,
    projects: value.projects.map((p) => {
      if (!record(p)) throw new Error("Invalid snapshot project");
      return {
        id: p.id,
        title: p.title,
        date: p.date,
        stage: p.stage,
        nextAction: p.nextAction,
        publicURL: p.publicURL,
        shared: true,
      };
    }),
  });
}
