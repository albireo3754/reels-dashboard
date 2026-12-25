export const projectStages = [
  "idea",
  "captured",
  "selected",
  "editing",
  "review",
  /** Work on the project is finished and it must not come back to the queue.
   * Says nothing about channels: each one keeps its own draft/scheduled/published state. */
  "done",
  "published",
] as const;
export type Stage = (typeof projectStages)[number];
export const projectStageLabels: Record<Stage, string> = {
  idea: "아이디어",
  captured: "촬영 완료",
  selected: "촬영본 선택",
  editing: "편집 중",
  review: "검토 대기",
  done: "작업 완료",
  published: "게시 완료",
};
/** `operation`: planning or housekeeping work (a weekly upload queue, an application, a tidy-up), not a shoot. */
export const projectKinds = ["content", "operation"] as const;
export type ProjectKind = (typeof projectKinds)[number];
export const projectKindLabels: Record<ProjectKind, string> = {
  content: "콘텐츠",
  operation: "운영",
};
export const projectDateBases = ["capture", "publication", "record"] as const;
export interface LocalResource {
  role: "footage" | "final" | "cover" | "draft" | "document" | "folder";
  path: string;
  label: string;
}
export interface Project {
  outbound?: import("./outbound").ProjectOutbound;
  production?: import("../../shared/production-project").Production;
  id: string;
  /** Omitted means `content`. */
  kind?: ProjectKind;
  /** The user's own working order: 1 comes first. Only orders work; it never changes whether a project is done. */
  priority?: number;
  title: string;
  date: string;
  stage: Stage;
  nextAction: string;
  publicURL: string;
  shared: boolean;
  resources?: LocalResource[];
  localNotes?: string;
  dateBasis?: "capture" | "publication" | "record";
  /** Per-channel posting state. `stage` and `publicURL` stay the project-wide summary. */
  publications?: import("../../shared/publications").Publication[];
  /** Drafts of what to make next from this footage: a proven hook crossed with this source. */
  pitches?: import("../../shared/topic-pitch").TopicPitch[];
  sourceBoard?: import("../../shared/source-board").SourceBoard;
}
export interface Dashboard {
  schemaVersion: 1;
  projects: Project[];
  updatedAt: string;
}
export interface Snapshot {
  schemaVersion: 1;
  generatedAt: string;
  projects: Pick<
    Project,
    "id" | "title" | "date" | "stage" | "nextAction" | "publicURL"
  >[];
}
export const emptyDashboard = (): Dashboard => ({
  schemaVersion: 1,
  projects: [],
  updatedAt: new Date().toISOString(),
});
