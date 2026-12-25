import type { Project } from "../domain/content/project";

export function isYoutubeEpisode(project: Project) {
  return project.publications?.some(p => p.channel === "youtube" && p.format !== "shorts")
    || /후라이윤\s*EP\s*\d+/iu.test(project.title.normalize("NFC"));
}

export const isEpisodeVideo = (file: string) => /\.(mov|mp4|m4v)$/i.test(file);
export type EpisodeApiTranscript =
  | { status: "added" | "reused"; directory: string }
  | { status: "skipped"; reason: string };
export interface EpisodeTranscriptionResult { directory: string; reused: boolean; api: EpisodeApiTranscript }
export interface EpisodeTranscriptionBridge {
  run(projectId: string, linkedSource?: string): Promise<EpisodeTranscriptionResult | null>;
}
