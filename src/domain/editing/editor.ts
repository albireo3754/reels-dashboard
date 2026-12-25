export interface CaptionCue {
  id: string;
  start: number;
  end: number;
  text: string;
}
export interface EditSettings {
  place: {
    useDefaultPosition: boolean;
    name: string;
    description: string;
    material: "none" | "tape" | "rectangle";
    x: number;
    y: number;
    offsetX?: number;
    offsetY?: number;
    size: number;
    persistent: boolean;
    showDuring: string;
  };
  captions: { fontSizeRatio: number; y: number; items: CaptionCue[] };
  cover: {
    useDefaultPosition: boolean;
    time: number;
    hook: string;
    template: "rosy-auto" | "rosy-large" | "rosy-follow";
    x: number;
    y: number;
    placeX: number;
    placeY: number;
    hookOffsetX?: number;
    hookOffsetY?: number;
    placeOffsetX?: number;
    placeOffsetY?: number;
    hookSize?: number;
    followCta?: string;
    followSignature?: string;
    followDarkness?: number;
    /**
     * `video` reads the editing source at `time`; `separate` reads the cover
     * original attached to the project. Absent keeps the old single-source
     * behaviour, so saved projects open unchanged.
     */
    sourceMode?: "video" | "separate";
    /** Frame-ratio crop of the cover background. Absent means the whole frame. */
    crop?: { x: number; y: number; width: number; height: number };
    /**
     * Percent deltas applied to the cover background only. Hook, pin and
     * signature keep their own colours and placement; absent means no change.
     */
    adjust?: { brightness: number; contrast: number; saturation: number };
  };
}
/** A cover original selected apart from `EditorProject.source`. */
export interface CoverSource {
  kind: "video" | "image";
  name: string;
  /** null for a still image. */
  duration: number | null;
  width: number;
  height: number;
  /** Streams the original file for inspection; the editing source is untouched. */
  url: string;
}
export interface EditorSource {
  id: string;
  name: string;
  duration: number;
  width: number;
  height: number;
  hdr: boolean;
  hasAudio: boolean;
  /** Streams the original source file as is (HDR included); no copy is made on import. */
  videoURL: string;
}
export interface EditorProject {
  schemaVersion: 1;
  id: string;
  source: EditorSource;
  settings: EditSettings;
  updatedAt: string;
  /** Present once a cover original was selected; the file itself lives in the record. */
  coverSource?: CoverSource;
}
export interface EditorSummary {
  id: string;
  name: string;
  updatedAt: string;
}
export interface RenderJob {
  id: string;
  projectId: string;
  state: "running" | "completed" | "cancelled" | "failed";
  phase: string;
  progress: number;
  error?: string;
  outputPath?: string;
  coverPath?: string;
  manifestPaths?: string[];
}
export interface EditorBridge {
  runtime(): Promise<{ available: boolean; message: string }>;
  chooseVideo(): Promise<EditorProject | null>;
  fromPhotos(selection: {
    groupID: string;
    indexRunID: string;
    assetID: string;
  }): Promise<EditorProject>;
  list(): Promise<EditorSummary[]>;
  load(id: string): Promise<EditorProject>;
  save(project: EditorProject): Promise<EditorProject>;
  /**
   * `coverBaseline` renders the cover background without its brightness,
   * contrast and saturation values, so the same engine can show before/after.
   */
  preview(
    project: EditorProject,
    time: number,
    kind: "video" | "cover",
    coverBaseline?: boolean,
  ): Promise<string>;
  /** Attach a cover original (video or still) to a saved project; null removes it. */
  setCoverSource(
    project: EditorProject,
    sourcePath: string | null,
  ): Promise<EditorProject>;
  /** Ask for a cover original file and attach it; null when the dialog is cancelled. */
  chooseCoverSource(project: EditorProject): Promise<EditorProject | null>;
  export(
    project: EditorProject,
    target?: "both" | "cover",
  ): Promise<RenderJob | null>;
  job(id: string): Promise<RenderJob>;
  cancel(id: string): Promise<void>;
  reveal(id: string): Promise<void>;
  /**
   * Makes (or reuses) an SDR playback copy after the renderer could not play the
   * original at `source.videoURL`, and returns the copy's URL. Imports never create
   * one in advance.
   */
  playbackCopy?(id: string): Promise<string>;
}
export function defaultEditSettings(duration: number): EditSettings {
  return {
    place: {
      useDefaultPosition: true,
      name: "",
      description: "",
      material: "tape",
      x: 0.5,
      y: 0.24,
      size: 0.042,
      persistent: true,
      showDuring: "",
    },
    captions: { fontSizeRatio: 0.045, y: 0.65, items: [] },
    cover: {
      useDefaultPosition: true,
      time: 0,
      hook: "",
      template: "rosy-auto",
      x: 0.07,
      y: 0.6,
      placeX: 0.5,
      placeY: 0.21,
    },
  };
}
/** Neutral background correction; a reset removes `cover.adjust` rather than storing it. */
export const coverAdjustDefaults = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
} as const;

export interface AgentUiBridge {
  reportContext(context: {
    projectId: string | null;
    dirty: boolean;
    time: number;
    active: boolean;
    busy: boolean;
  }): Promise<void>;
  onProjectChanged(callback: (project: EditorProject) => void): () => void;
  onProjectOpened(callback: (project: EditorProject) => void): () => void;
  onRenderStarted(callback: (job: RenderJob) => void): () => void;
}

export const followCoverDefaults = {
  hook: "여행 전에 알아둘 정보를\n더 보고 싶다면",
  cta: "팔로우해 주세요!",
  signature: "@your_account 🌹",
  darkness: 0.3,
} as const;
