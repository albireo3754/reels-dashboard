import type { EditorProject } from "../../../domain/editing/editor";
import { validateEditSettings } from "../../../domain/editing/editor-model";

export const formatSeconds = (value: number) =>
  `${Math.floor(value / 60)}:${(value % 60).toFixed(2).padStart(5, "0")}`;
export const signature = (project: EditorProject) =>
  JSON.stringify({
    id: project.id,
    settings: project.settings,
    coverSource: project.coverSource?.name ?? null,
  });
export const clampedTime = (time: number, duration: number) =>
  Math.min(Math.max(0, time), Math.max(0, duration - 0.01));
/** The cover time bound: the separate video's length, or none for a still image. */
export const coverTimeLimit = (project: EditorProject) =>
  project.settings.cover.sourceMode === "separate" && project.coverSource
    ? (project.coverSource.duration ?? 0)
    : project.source.duration;
export function validate(project: EditorProject, kind: "video" | "cover" | "export") {
  const separate =
    project.settings.cover.sourceMode === "separate" && project.coverSource;
  validateEditSettings(
    project.settings,
    project.source.duration,
    kind,
    separate ? (project.coverSource?.duration ?? null) : undefined,
  );
}
