// What each kind of id names and where an agent finds one, for the help pages and for a refused or missing id.
import { projectSummary, type IdKind } from "../tools";
import type { Guidance } from "./outcome";

type IdSource = {
  /** Reads as "The id of <name>". */
  name: string;
  /** The read that has such ids, and where. */
  read?: string;
  field: string;
  /** What to say about a wrong one. */
  hint?: string;
};
const idSources: Record<IdKind, IdSource> = {
  "editor-project": {
    name: "an editing project",
    read: projectSummary,
    field: ".data.editorProjects[].id",
    hint: "This flag takes an editing project id: .data.editorProjects[].id, not a dashboard id. The list has the 10 latest; --query finds an older one by name.",
  },
  "content-card": {
    name: "a content card",
    read: projectSummary,
    field: ".data.dashboard.projects[].id",
    hint: "This flag takes a content card id: .data.dashboard.projects[].id, not an editing project id. --query finds a card by a part of its title.",
  },
  "edits-project": {
    name: "a project of the Edits app",
    read: "edits-clip-list",
    field: ".data.project.id",
    hint: "This flag takes a project id of the Edits app: .data.project.id of the project open there. No id from list-projects works.",
  },
  "render-job": {
    name: "a render job",
    read: "status",
    field: ".data.app.jobs[].id",
    hint: "Use a render job id from .data.app.jobs[].id.",
  },
  // The app lists no slow-motion jobs, so there is nothing to run.
  "slowmo-job": {
    name: "a slow-motion job",
    field: ".data.id in the answer of reels start-slowmo",
    hint: "Only the answer of start-slowmo has this id, and the app forgets it when it quits. If the job is gone, look for the file at its outputPath.",
  },
  "download-job": {
    name: "a download job",
    read: "get-app-state",
    field: ".data.icloudDownloads.jobs[].jobId",
    hint: "Use a jobId from .data.icloudDownloads.jobs.",
  },
  "download-copy": {
    name: "a local copy",
    read: "get-app-state",
    field: ".data.icloudDownloads.copies[].copyId",
    hint: "Use a copyId from .data.icloudDownloads.copies.",
  },
  "delivery-job": {
    name: "a delivery",
    read: "get-app-state",
    field: ".data.deliveries[].id",
    hint: "Use an id from .data.deliveries.",
  },
  form: { name: "a form", read: "forms-list", field: ".data.forms[].formId" },
  schedule: { name: "a schedule", read: "get-schedules", field: ".data.schedules[].id" },
};

/** For a help page: what the id names, and where to read one. */
export function idText(kind: IdKind) {
  const { name, read, field } = idSources[kind];
  return `The id of ${name}: ${field}${read ? ` of reels ${read}` : ""}.`;
}

/** After an id that was refused or names nothing. */
export function idGuidanceFor(kind: IdKind): Guidance {
  const { read, hint } = idSources[kind];
  return { ...(read ? { next: [`reels ${read}`] } : {}), ...(hint ? { hint } : {}) };
}
