import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { isMissing, writeFileAtomic } from "../../shared/lib/fs";
import { mediaScenesSchema } from "../../shared/story-media";
import { executeWorkflowInput, isMarkdownRecall, type WorkflowRun } from "../../shared/workflow";
import { checkedImage, readWorkspaceJson, resolveFile } from "./files";

const draftPath = "drafts/long.markup.md";
const notePath = "context/recall.md";
const maxBytes = 200_000;
export const recallSaveInput = executeWorkflowInput.extend({
  text: z.string().max(maxBytes),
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

async function readNote(workspace: string) {
  const file = path.join(workspace, notePath);
  let text = "";
  try {
    if (!(await lstat(file)).isFile()) throw new Error("일반 Markdown 파일이 필요해요.");
    text = await readText(await resolveFile(workspace, notePath));
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  return { text, revision: createHash("sha256").update(text).digest("hex") };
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
  return { text, revision: createHash("sha256").update(text).digest("hex") };
}

export async function recallImage(run: WorkflowRun, preview: string) {
  if (!(await previews(run)).includes(preview)) throw new Error("등록된 장면 사진만 열 수 있어요.");
  const { file, type } = await checkedImage(run.workspace, preview);
  return { src: `data:${type};base64,${(await readFile(file)).toString("base64")}` };
}
