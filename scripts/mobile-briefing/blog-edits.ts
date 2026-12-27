// Manuscript edits proposed on the mobile site or in a GPT chat. The bridge uploads the
// paragraph lists of unpublished manuscripts, takes the queued proposals, applies each one to
// the canonical file on this Mac and reports the outcome. Manuscript text and paths never
// enter logs or the ledger; only ids and fixed status codes do.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { EditorConfig } from "../../src/backend/blog/store";
import type { RemoteEdit, RemoteOutcome } from "../../src/backend/blog/remote-edit";
import type { RawRequest } from "./instruction-runner/api";
import { execText } from "./instruction-runner/exec";
import { ensurePrivateDir, writePrivateFile } from "./instruction-runner/ledger";
import { UUID } from "./instruction-runner/shared";

const SWITCH_FILE = "blog-edits.json";
const LEDGER_DIR = "blog-edits";
const PROJECTS_TTL_MS = 60_000;
const MAX_FAILURES = 3;
/** The site's limits for one sync and one paragraph list. */
const MAX_OUTLINES = 300;
const MAX_SYNC_BYTES = 64 * 1024;
const MAX_PARAGRAPHS = 600;
const MAX_OUTLINE_BYTES = 1024 * 1024;
const MAX_CONTENT_ID = 160;
/** Text that must not leave this Mac; the same rule as blog-reader-sync.py. */
const INTERNAL_TEXT = /\/(?:Users|home)\/|file:\/\/|\.\.\/|!\[\[|side\/blog\/|<!--/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export type EditableProject = { id: string; title: string; config: EditorConfig };

/** Unpublished blog cards with a linked manuscript, read from the profile without the app. */
export async function readEditableProjects(userData: string): Promise<EditableProject[]> {
  const { LocalStore } = await import("../../src/backend/storage/local-store");
  const { hasStore } = await import("../../src/backend/storage/unified-store");
  const { blogProjectsFrom, blogQuery } = await import("../../src/backend/blog/blog-projects");
  // A wrong folder reads as an empty dashboard, which would clear every list on the site.
  if (!hasStore(userData) && !existsSync(path.join(userData, "dashboard.json")))
    throw new Error("PROFILE_MISSING");
  const { projects: cards } = await new LocalStore(userData).load();
  const query = blogQuery(userData);
  // No `register`: the bridge never writes to the app's store.
  const { projects } = await blogProjectsFrom(
    cards,
    query && { ids: query.ids, progress: query.progress },
  );
  return projects
    .filter((p) => !p.published)
    .map(({ id, title, config }) => ({ id, title, config }));
}

/** Parses blog-edits.json. Anything unexpected turns the feature off (fail closed). */
export function parseBlogEditConfig(raw: unknown): {
  enabled: boolean;
  readerSyncLabel: string | null;
  valid: boolean;
} {
  const off = { enabled: false, readerSyncLabel: null, valid: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return off;
  const { enabled = false, readerSyncLabel = null, ...unknown } = raw as Record<string, unknown>;
  if (Object.keys(unknown).length || typeof enabled !== "boolean") return off;
  if (readerSyncLabel === null) return { enabled, readerSyncLabel, valid: true };
  if (typeof readerSyncLabel !== "string" || !LABEL.test(readerSyncLabel)) return off;
  return { enabled, readerSyncLabel, valid: true };
}

async function loadSwitch(root: string) {
  try {
    return parseBlogEditConfig(JSON.parse(await readFile(path.join(root, SWITCH_FILE), "utf8")));
  } catch {
    return parseBlogEditConfig(null);
  }
}

type Outcome =
  | RemoteOutcome
  | { status: "rejected"; errorCode: "CONTENT_UNAVAILABLE" | "APPLY_FAILED" };
type QueuedEdit = RemoteEdit & { contentId: string };

function queuedEdit(value: unknown): QueuedEdit | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const text = (key: string) => typeof v[key] === "string" && (v[key] as string).length > 0;
  if (!["id", "contentId", "paragraphId", "baseRevision", "before", "text"].every(text)) return null;
  // The id names the ledger file.
  if (!UUID.test(v.id as string) || (v.origin !== "mobile" && v.origin !== "chat")) return null;
  return v as unknown as QueuedEdit;
}

/** The code of a failure, never its message: messages can carry local paths. */
function codeOf(error: unknown): string {
  const { code } = (error ?? {}) as { code?: unknown };
  if (typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)) return code;
  return messageOf(error) === "PROFILE_MISSING" ? "PROFILE_MISSING" : "UNKNOWN";
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "");

async function kickLaunchAgent(label: string) {
  await execText("/bin/launchctl", ["kickstart", `gui/${process.getuid!()}/${label}`]);
}

export function createBlogEditRunner(deps: {
  root: string;
  request: RawRequest;
  projects: () => Promise<EditableProject[]>;
  log: (message: string) => void;
  kick?: (label: string) => Promise<void>;
}): { tick(): Promise<void> } {
  const { root, request, log, kick = kickLaunchAgent } = deps;
  const ledger = path.join(root, LEDGER_DIR);
  const ledgerFile = (id: string) => path.join(ledger, id + ".json");
  const failures = new Map<string, number>();
  /** A list the site refused (400/413) is not sent again until the manuscript changes. */
  const refused = new Map<string, string>();
  type Outline = ReturnType<typeof import("../../src/backend/blog/remote-edit").outlineOf>;
  const outlines = new Map<string, Outline>();
  let cached: { at: number; list: EditableProject[] } | null = null;
  const app = () => import("../../src/backend/blog/remote-edit");
  /** Problems that are still there, by subject. The loop runs every 10 seconds, so each is logged once. */
  const problems = new Map<string, string>();
  function setProblem(subject: string, problem: string | null) {
    const known = problems.get(subject);
    if (problem === null) {
      if (problems.delete(subject)) log(`${subject} RECOVERED`);
    } else if (known !== problem) {
      problems.set(subject, problem);
      log(`${subject} ${problem}`);
    }
  }
  const send = (method: string, route: string, body: string) =>
    request("/api/bridge/blog-edits/" + route, {
      method,
      headers: { "Content-Type": "application/json" },
      body,
    });

  async function editable() {
    if (!cached || Date.now() - cached.at >= PROJECTS_TTL_MS)
      cached = { at: Date.now(), list: await deps.projects() };
    return cached.list;
  }

  /** Re-parses a manuscript only when its bytes changed. */
  async function readOutline(project: EditableProject): Promise<Outline> {
    const text = await readFile(project.config.canon, "utf8");
    const revision = createHash("sha256").update(text).digest("hex");
    const known = outlines.get(project.id);
    if (known?.revision === revision) return known;
    const outline = (await app()).outlineOf(text);
    outlines.set(project.id, outline);
    return outline;
  }

  /** Uploads what changed; returns the queued proposals, or null when the site is off or old. */
  async function sync(projects: EditableProject[]): Promise<unknown[] | null> {
    const bodies = new Map<string, { revision: string; body: string }>();
    const entries: string[] = [];
    let bytes = Buffer.byteLength('{"outlines":[]}');
    let left = 0;
    for (const project of projects) {
      // One id the site cannot take would make it refuse the whole sync.
      if (!project.id || project.id.length > MAX_CONTENT_ID) continue;
      try {
        const outline = await readOutline(project);
        setProblem(`blog outline ${project.id}`, null);
        const body = JSON.stringify({ contentId: project.id, ...outline });
        const shown = [outline.title, ...outline.paragraphs.flatMap((p) => [p.bundle, p.text])];
        if (shown.some((s) => INTERNAL_TEXT.test(s))) continue;
        if (outline.paragraphs.length > MAX_PARAGRAPHS || Buffer.byteLength(body) > MAX_OUTLINE_BYTES)
          continue;
        const entry = JSON.stringify({ contentId: project.id, revision: outline.revision });
        const size = Buffer.byteLength(entry) + (entries.length ? 1 : 0);
        // A list over the limit is refused whole, which would stop every manuscript.
        if (left || entries.length === MAX_OUTLINES || bytes + size > MAX_SYNC_BYTES) {
          left++;
          continue;
        }
        bytes += size;
        entries.push(entry);
        bodies.set(project.id, { revision: outline.revision, body });
      } catch {
        setProblem(`blog outline ${project.id}`, "UNREADABLE");
      }
    }
    setProblem("blog sync list", left ? `OVER_LIMIT ${left} left out` : null);
    const response = await send("POST", "sync", `{"outlines":[${entries.join(",")}]}`);
    setProblem("blog sync", response.status === 200 ? null : `HTTP_${response.status}`);
    if (response.status !== 200) return null;
    const reply = (await response.json()) as Record<string, unknown> | null;
    if (reply?.enabled !== true) return null;
    for (const id of Array.isArray(reply.want) ? reply.want : []) {
      const outline = bodies.get(id);
      if (!outline || refused.get(id) === outline.revision) continue;
      const { status } = await send("PUT", "outline", outline.body);
      if (status === 400 || status === 413) refused.set(id, outline.revision);
      setProblem(`blog upload ${id}`, status === 200 ? null : `HTTP_${status}`);
    }
    return Array.isArray(reply.edits) ? reply.edits : [];
  }

  /** The ledger entry goes once the site holds the outcome or refused it for good. */
  async function report(id: string, outcome: Outcome) {
    // A lost report must not hold back the other proposals or the new outline.
    const status = await send("POST", id + "/result", JSON.stringify(outcome)).then(
      (r) => r.status,
      () => 0,
    );
    if ([200, 404, 409].includes(status)) await unlink(ledgerFile(id));
    setProblem(`blog report ${id}`, [200, 404, 409].includes(status) ? null : `FAILED ${status}`);
  }

  /** Outcomes whose report was lost, including for proposals cancelled on the site meanwhile. */
  async function reportLeftovers(): Promise<Set<string>> {
    const settled = new Set<string>();
    for (const name of (await readdir(ledger)).filter((n) => n.endsWith(".json"))) {
      const id = name.slice(0, -".json".length);
      if (!UUID.test(id)) continue;
      let outcome: Outcome;
      try {
        outcome = JSON.parse(await readFile(ledgerFile(id), "utf8"));
      } catch {
        // Applying the same proposal again is safe, so an unreadable entry is simply dropped.
        log(`blog edit ${id} LEDGER_INVALID`);
        await unlink(ledgerFile(id));
        continue;
      }
      settled.add(id);
      await report(id, outcome);
    }
    return settled;
  }

  /** The outcome of one proposal; null means try again next tick. */
  async function settle(edit: QueuedEdit, projects: EditableProject[]): Promise<Outcome | null> {
    const project = projects.find((p) => p.id === edit.contentId);
    if (!project) return { status: "rejected", errorCode: "CONTENT_UNAVAILABLE" };
    try {
      const { contentId: _, ...remote } = edit;
      return await (await app()).applyRemoteEdit(project.config, remote);
    } catch (error) {
      if (messageOf(error) === "BUSY") {
        setProblem(`blog edit ${edit.id}`, "BUSY");
        return null;
      }
      const count = (failures.get(edit.id) ?? 0) + 1;
      failures.set(edit.id, count);
      log(`blog edit ${edit.id} ATTEMPT_FAILED ${count}`);
      return count < MAX_FAILURES ? null : { status: "rejected", errorCode: "APPLY_FAILED" };
    }
  }

  async function tick() {
    const config = await loadSwitch(root);
    if (!config.enabled) return;
    let projects: EditableProject[];
    try {
      projects = await editable();
      setProblem("Blog edit projects", null);
    } catch (error) {
      // An empty list would make the site drop every outline, so this tick sends nothing.
      setProblem("Blog edit projects", `unavailable (${codeOf(error)})`);
      return;
    }
    const queued = await sync(projects);
    if (!queued) return;
    await ensurePrivateDir(ledger);
    const settled = await reportLeftovers();
    const unusable = queued.some((value) => !queuedEdit(value));
    setProblem("blog edit queue", unusable ? "PROPOSAL_INVALID" : null);
    let applied = false;
    for (const value of queued) {
      const edit = queuedEdit(value);
      if (!edit) continue;
      if (settled.has(edit.id)) continue;
      const outcome = await settle(edit, projects);
      if (!outcome) continue;
      await writePrivateFile(ledgerFile(edit.id), JSON.stringify(outcome));
      failures.delete(edit.id);
      problems.delete(`blog edit ${edit.id}`);
      applied ||= outcome.status === "applied";
      log(
        `blog edit ${edit.id} ${outcome.status}` +
          ("errorCode" in outcome ? " " + outcome.errorCode : ""),
      );
      await report(edit.id, outcome);
    }
    if (!applied) return;
    await sync(projects);
    if (config.readerSyncLabel)
      await kick(config.readerSyncLabel).catch(() => log("Blog reader sync could not be started."));
  }
  return { tick };
}
