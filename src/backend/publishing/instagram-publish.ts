import { uniqueEditsProjectTitle } from "../../engine/edits";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import type { EditsBridge } from "../../domain/publishing/edits";
import { canShareInstagramFromEdits, isEditsCaption } from "../../domain/publishing/edits-final-share";
import type { InstagramPublishInput } from "../../domain/publishing/instagram-publish";
import type { Project } from "../../domain/content/project";
import type { EditsFinalShare } from "./edits-final-share";

const run = promisify(execFile);
const exportsDir = () => path.join(os.homedir(), "Movies/Edits/Exports");
const exportsList = (dir: string) => readdir(dir).catch((error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return [] as string[];
  throw error;
});
const lock = async (...args: string[]) => { await run(path.join(os.homedir(), ".local/bin/edits-lock"), args); };
const acct = (s: string) => s.replace(/^@/, "").toLowerCase();

export async function publishInstagram(input: InstagramPublishInput, share: EditsFinalShare, edits: EditsBridge,
  lookup: (id: string) => Promise<Project | undefined>, local = { lock, exportDirectory: exportsDir() }) {
  const { projectId, mode } = input;
  const editsProjectId = input.editsProjectId?.toUpperCase();
  const prior = await share.previous(projectId);
  if (input.dryRun && prior?.state === "pending") return { state: "blocked", reason: "unresolved-publication" };
  if (!input.dryRun && prior?.state === "confirmed") return prior;
  if (!input.dryRun && !prior && mode === "status") return { state: "not-requested" };
  const owner = "instagram-" + randomUUID();
  try {
    await local.lock("acquire", "--owner", owner, "--purpose", "Instagram " + (input.dryRun ? "dry-run" : mode), "--project", projectId);
  } catch (error) {
    if ((error as { code?: number }).code !== 3) throw error;
    await local.lock("cancel", "--owner", owner);
    return { state: "blocked", reason: "edits-busy" };
  }
  try {
    if (prior && !input.dryRun) return await share.recheck(projectId);
    const project = await lookup(projectId);
    if (!project || (input.dryRun ? (project.kind ?? "content") !== "content" || !project.publications?.some(p => p.channel === "instagram") : !canShareInstagramFromEdits(project))) return { state: "blocked", reason: "card-not-publishable" };
    const account = acct(input.account!);
    const caption = input.caption ?? await share.documentCaption(project);
    if (!caption || !isEditsCaption(caption)) return { state: "blocked", reason: "caption" };
    const cover = input.coverPath && await realpath(input.coverPath);
    if (cover && !(await stat(cover)).isFile()) throw new Error("Invalid cover file");
    const status = await edits.request("reels_edits_status", {}) as {
      installed: boolean; running: boolean; screenLocked: boolean | string; trusted: boolean; screenCaptureAllowed: boolean
    };
    if (!status.installed || !status.running || status.screenLocked === true || !status.trusted || !status.screenCaptureAllowed)
      return { state: "blocked", reason: "edits-connection", status };
    if (!input.dryRun && mode === "check") return { state: "checked", projectId, editsProjectId, account, cover: cover ?? "first-frame", caption, status };
    if (input.resumeExportPath) {
      if (!input.dryRun) throw new Error("An existing share sheet can only be rehearsed");
      const title = await uniqueEditsProjectTitle(editsProjectId!);
      const dir = await realpath(local.exportDirectory);
      const file = await realpath(input.resumeExportPath);
      if (path.dirname(file) !== dir) throw new Error("The export must be in the Edits Exports directory");
      const prefix = title + " ";
      const matches = (await exportsList(dir)).filter(name => {
        const normalized = name.normalize("NFC");
        return normalized.startsWith(prefix) && /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}\.mp4$/.test(normalized.slice(prefix.length));
      });
      const files = await Promise.all(matches.map(async name => {
        const location = path.join(dir, name);
        const info = await stat(location);
        return { location: await realpath(location), modified: info.mtimeMs, valid: info.isFile() && info.size > 0 };
      }));
      files.sort((a, b) => b.modified - a.modified);
      if (!files[0]?.valid || files[0].location.normalize("NFC") !== file.normalize("NFC") ||
          files[1]?.modified === files[0].modified) throw new Error("Expected the latest unique export for this project");
      const prepared = await share.prepare(undefined, account, cover, true, title);
      if (JSON.stringify(await lookup(projectId)) !== JSON.stringify(project)) return { state: "blocked", reason: "card-changed" };
      const review = await share.rehearse(projectId, prepared.windowKey, account, caption);
      return { ...review, exportPath: file, resumed: true, cover: prepared.cover === "file" ? cover : prepared.cover,
        coverFallbackReason: prepared.coverFallbackReason, sharePressed: false };
    }
    const readTimeline = async () => await edits.request("reels_edits_clip_list", { projectId: editsProjectId }) as {
      project?: { id: string; clips: { id: string }[] }; clips: { id: string }[]
    };
    let active = await readTimeline();
    if (!active.project) {
      try {
        await edits.request("reels_edits_open_project", { projectId: editsProjectId, dryRun: false });
      } catch (error) {
        // The old home window can disappear during AXPress. Do not press again.
        const deadline = Date.now() + 8_000;
        do {
          await delay(300);
          active = await readTimeline().catch(() => active);
        } while (!active.project && Date.now() < deadline);
        if (!active.project) throw error;
      }
      if (!active.project) active = await readTimeline();
    }
    const projectClips = new Set(active.project?.clips.map(c => c.id));
    const witness = active.clips.find(c => projectClips.has(c.id));
    if (!witness || active.project?.id.toLowerCase() !== editsProjectId!.toLowerCase())
      return { state: "blocked", reason: "wrong-timeline" };
    const before = new Set(await exportsList(local.exportDirectory));
    // Only a rehearsal may fall back to the first frame when the chooser cannot verify the cover.
    const prepared = await share.prepare(witness.id, account, cover, Boolean(input.dryRun));
    const windowKey = prepared.windowKey;
    const coverUsed = {
      cover: prepared.cover === "file" ? cover! : "first-frame",
      ...(prepared.coverFallbackReason ? { coverFallbackReason: prepared.coverFallbackReason } : {}),
    };
    const files = (await exportsList(local.exportDirectory)).filter(f => !before.has(f) && /\.mp4$/i.test(f));
    if (files.length !== 1) return { state: "blocked", reason: "ambiguous-export" };
    const exportPath = path.join(local.exportDirectory, files[0]);
    if (!(await stat(exportPath)).size) return { state: "blocked", reason: "empty-export" };
    if (JSON.stringify(await lookup(projectId)) !== JSON.stringify(project)) return { state: "blocked", reason: "card-changed" };
    if (input.dryRun) {
      const review = await share.rehearse(projectId, windowKey, account, caption);
      return { ...review, exportPath, ...coverUsed, sharePressed: false };
    }
    let preview = await share.preview(projectId, windowKey);
    if (preview.state !== "ready") return preview;
    if (!preview.everyone || acct(preview.account) !== account) return { state: "blocked", reason: "account-or-audience" };
    if (preview.caption !== caption) preview = await share.applyCaption(projectId, preview.token, caption);
    if (preview.state !== "ready") return preview;
    if (!preview.everyone || acct(preview.account) !== account || preview.caption !== caption)
      return { state: "blocked", reason: "share-fields-changed" };
    const result = await share.confirm(projectId, preview.token);
    return { ...result, exportPath, ...coverUsed };
  } finally {
    await local.lock("release", "--owner", owner);
  }
}
