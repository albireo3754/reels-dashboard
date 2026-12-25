import type { Project } from "../../../../domain/content/project";
import type { EditorSummary } from "../../../../domain/editing/editor";
import { currentRunProgress, type ProjectProgress } from "../../../../domain/content/project-progress";
import { projectState, type ProjectStateView } from "../../../../domain/content/project-state";

/** How far back an edit, export or workflow step still counts as "being made now". */
export const nowMakingWindowHours = 72;
export const nowMakingLimit = 4;

export interface NowMakingItem {
  project: Project;
  state: ProjectStateView;
  /** What is being made, e.g. 릴스 · 블로그. Empty when nothing says. */
  outputs: string[];
  /** Latest edit save, recorded export or workflow step of this card. */
  lastActivity: string;
  progress?: ProjectProgress;
}

const outputLabels = {
  instagram: "릴스",
  "naver-clip": "네이버클립",
  blog: "블로그",
  youtube: "유튜브",
} as const;

/** Channels still to come; a card with only video edits and no channel yet is a reel. */
function outputsOf(project: Project, state: ProjectStateView): string[] {
  const labels = state.pendingChannels.map(({ channel }) => {
    const publication = project.publications?.find((p) => p.channel === channel);
    return channel === "youtube" && publication?.format === "shorts" ? "유튜브 쇼츠" : outputLabels[channel];
  });
  if (!labels.length && project.production?.edits.some((e) => e.kind === "video")) labels.push(outputLabels.instagram);
  return [...new Set(labels)];
}

/**
 * The cards someone is actually making right now: content (not operations or the per-day
 * `capture:` placeholders) that is not finished or waiting on a booked post, and whose edit,
 * export or workflow run moved within the last {@link nowMakingWindowHours} hours. Newest first.
 */
export function selectNowMaking({
  projects,
  edits,
  progress,
  now = new Date(),
  windowHours = nowMakingWindowHours,
  limit = nowMakingLimit,
}: {
  projects: readonly Project[];
  edits: readonly EditorSummary[];
  progress?: ReadonlyMap<string, ProjectProgress>;
  now?: Date;
  windowHours?: number;
  limit?: number;
}): NowMakingItem[] {
  const editTimes = new Map(edits.map((e) => [e.id, e.updatedAt]));
  const since = now.getTime() - windowHours * 3_600_000;
  const items: NowMakingItem[] = [];
  for (const project of projects) {
    if (project.kind === "operation" || project.id.startsWith("capture:")) continue;
    const state = projectState(project, now);
    if (state.state === "complete" || state.state === "scheduled") continue;
    const run = currentRunProgress(project, progress?.get(project.id));
    const times = [
      editTimes.get(project.id),
      ...(project.production?.mergedIds ?? []).map((id) => editTimes.get(id)),
      ...(project.production?.edits ?? []).filter((e) => e.kind === "video").map((e) => editTimes.get(e.id)),
      ...(project.production?.exports ?? []).map((e) => e.recordedAt),
      run?.updatedAt,
    ].filter((t): t is string => !!t && Date.parse(t) <= now.getTime() + 60_000);
    const latest = times.reduce<string | undefined>((a, t) => (!a || Date.parse(t) > Date.parse(a) ? t : a), undefined);
    if (!latest || Date.parse(latest) < since) continue;
    items.push({ project, state, outputs: outputsOf(project, state), lastActivity: latest, ...(run ? { progress: run } : {}) });
  }
  return items.sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity)).slice(0, limit);
}

/** "방금", "12분 전", "3시간 전", "어제", "2일 전". */
export function agoLabel(iso: string, now: Date = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000));
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "어제" : `${days}일 전`;
}
