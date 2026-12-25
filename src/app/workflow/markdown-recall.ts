import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isMissing, writeFileAtomic } from "../../shared/node/fs";
import { mediaScenesSchema } from "../../domain/workflow/story-media";
import { executeWorkflowInput, isMarkdownRecall, type WorkflowRun } from "../../domain/workflow/workflow";
import { checkedImage, readWorkspaceJson, resolveFile } from "./files";

const draftPath = "drafts/long.markup.md";
const notePath = "context/recall.md";
const maxBytes = 200_000;
export const recallSaveInput = executeWorkflowInput.extend({
  text: z.string().max(maxBytes),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const recallAppendInput = executeWorkflowInput.extend({
  noteLength: z.number().int().min(0).max(maxBytes),
  text: z.string().min(1).max(maxBytes).refine((text) => text.trim().length > 0),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const recallImageInput = executeWorkflowInput.extend({
  preview: z.string().min(1).max(2000),
});

export function assertRecall(run: WorkflowRun, taskId: string) {
  if (!isMarkdownRecall(run) || run.task?.taskId !== taskId)
    throw new Error("STALE_TASK: 현재 기억 메모 작업을 다시 열어주세요.");
}

async function readText(file: string) {
  if ((await stat(file)).size > maxBytes) throw new Error("문서가 너무 커요.");
  return readFile(file, "utf8");
}

const revisionOf = (text: string) => createHash("sha256").update(text).digest("hex");
const snapshot = (text: string) => ({ text, revision: revisionOf(text), noteLength: Buffer.byteLength(text) });

async function readNote(workspace: string) {
  const file = path.join(workspace, notePath);
  let text = "";
  try {
    if (!(await lstat(file)).isFile()) throw new Error("일반 Markdown 파일이 필요해요.");
    const resolved = await resolveFile(workspace, notePath);
    if ((await stat(resolved)).size > maxBytes) throw new Error("문서가 너무 커요.");
    const bytes = await readFile(resolved);
    if (bytes.length > maxBytes) throw new Error("문서가 너무 커요.");
    text = bytes.toString("utf8");
    if (!Buffer.from(text).equals(bytes)) throw new Error("UTF-8 Markdown 메모가 필요해요.");
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  return snapshot(text);
}

async function previews(run: WorkflowRun) {
  const inventory = run.trackedFiles.find((file) => path.basename(file) === "media-scenes.json");
  if (!inventory) return [];
  const scenes = mediaScenesSchema.parse(
    await readWorkspaceJson(run.workspace, inventory, 2_000_000, "장면 목록이 너무 커요."),
  );
  return [...new Set(scenes.scenes.map((scene) => scene.preview))];
}

export async function readRecall(run: WorkflowRun) {
  const markdown = await readText(await resolveFile(run.workspace, draftPath));
  const allowed = await previews(run);
  const workspaceName = path.basename(run.workspace);
  const draft = markdown.replace(/!\[\[([^\]\n]+)\]\]/g, (_, embed: string) => {
    const [target, alias] = embed.split("|", 2);
    const match = allowed.find((file) =>
      target === file || target.endsWith("/" + workspaceName + "/" + file),
    );
    const label = (alias || path.basename(target)).replaceAll("[", "").replaceAll("]", "");
    return match ? `![${label}](/recall-image/${encodeURIComponent(match)})` : `[사진: ${label}]`;
  });
  return { draft, ...(await readNote(run.workspace)) };
}

export async function saveRecall(run: WorkflowRun, text: string, revision: string) {
  if (Buffer.byteLength(text) > maxBytes) throw new Error("메모가 너무 길어요.");
  const current = await readNote(run.workspace);
  if (current.revision !== revision) throw new Error("메모가 다른 곳에서 바뀌었어요. 현재 입력을 복사하고 다시 열어주세요.");
  const file = path.join(run.workspace, notePath);
  const directory = path.dirname(file);
  await mkdir(directory).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  if ((await realpath(directory)) !== directory) throw new Error("작업 폴더 안의 메모가 필요해요.");
  if (current.text !== text) await writeFileAtomic(file, text, { mode: 0o600 });
  return snapshot(text);
}

function entrySeparator(note: string) {
  return !note || note.endsWith("\n\n") ? "" : note.endsWith("\n") ? "\n" : "\n\n";
}

export async function appendRecall(run: WorkflowRun, input: z.infer<typeof recallAppendInput>) {
  const { text, revision, noteLength } = input;
  const current = await readNote(run.workspace);
  // The original UTF-8 prefix identifies the append position without putting IDs in user Markdown.
  const original = Buffer.from(current.text).subarray(0, noteLength).toString("utf8");
  if (Buffer.byteLength(original) !== noteLength || revisionOf(original) !== revision)
    throw new Error("STALE_RECALL: 메모가 다른 곳에서 바뀌었어요. 다시 읽고 확인해주세요.");
  const next = original + entrySeparator(original) + text;
  if (current.revision !== revision) {
    if (current.text === next || current.text.startsWith(next + entrySeparator(next)))
      return { ...current, alreadySaved: true };
    throw new Error("STALE_RECALL: 메모가 다른 곳에서 바뀌었어요. 다시 읽고 확인해주세요.");
  }
  // A client that reread after a lost response cannot re-add the same final paragraph.
  if (original === text || original.endsWith("\n\n" + text))
    return { ...current, alreadySaved: true };
  return { ...(await saveRecall(run, next, revision)), alreadySaved: false };
}

export async function recallImage(run: WorkflowRun, preview: string) {
  if (!(await previews(run)).includes(preview)) throw new Error("등록된 장면 사진만 열 수 있어요.");
  const { file, type } = await checkedImage(run.workspace, preview);
  return { src: `data:${type};base64,${(await readFile(file)).toString("base64")}` };
}
