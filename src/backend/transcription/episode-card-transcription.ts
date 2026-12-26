import { appendFile, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { Dashboard } from "../../domain/content/project";
import type { AgentSession } from "../../domain/editing/agent-session";
import { isEpisodeVideo, isYoutubeEpisode } from "../../domain/transcription/episode-transcription";
import type { TranscribeEpisodeInput, TranscribeEpisodeResult } from "../../domain/transcription/transcription";
import { codedError } from "../../shared/lib/errors";
import type { ContentLibrary } from "../content";
import type { LocalStore } from "../storage/local-store";
import { apiFiles, attachApiTranscript } from "./episode-api-transcript";
import { episodeFiles, episodeWorkDir, transcribeEpisode } from "./episode-transcription";
import type { MeetingNotes } from "./meeting-notes";

/** What the card or the input is missing, found before anything is transcribed or written. */
const refused = (message: string) => codedError("EPISODE_INPUT", message);

type Transcribe = (file: string, context: string) => Promise<{ text: string }>;

/**
 * The OpenAI wording of an episode, paid from its own credit feature.
 * QA only (`tests/electron/episode-api-transcript.spec.ts`): `REELS_EPISODE_API_FIXTURE` names a file that
 * holds what OpenAI would return, so the card flow runs without credits or network, and each call is
 * recorded in `<file>.calls` for the test to read.
 */
export function episodeWording(meeting: Pick<MeetingNotes, "transcribe">): Transcribe {
  const fixture = process.env.REELS_EPISODE_API_FIXTURE;
  if (!fixture) return (file, context) => meeting.transcribe(file, context, "episode-transcript");
  return async () => {
    await appendFile(fixture + ".calls", "called\n");
    return { text: (await readFile(fixture, "utf8")).trim() };
  };
}

export interface EpisodeCardTranscriptionOptions {
  store: Pick<LocalStore, "load" | "update">;
  content: Pick<ContentLibrary, "resolveMedia">;
  session: Pick<AgentSession, "assertWritable">;
  transcribe: Transcribe;
  /** The user's choice, or nothing when the dialog was cancelled. */
  chooseSource(): Promise<string | null | undefined>;
  chooseWorkDirectory(defaultPath: string): Promise<string | null | undefined>;
  changed(dashboard: Dashboard): void;
  /** Counts the whole run as active work. */
  track<T>(operation: () => Promise<T>): Promise<T>;
}

interface EpisodeRequest {
  id: string;
  linkedSource?: string;
  sourcePath?: string;
  workDirectory?: string;
  /** Ask for what the card does not say. Otherwise a missing source or folder is an error. */
  interactive: boolean;
}

/** Transcribes the footage of a YouTube episode card and links the result files to the card, one at a time. */
export class EpisodeCardTranscription {
  private running = false;

  constructor(private options: EpisodeCardTranscriptionOptions) {}

  /** From the card: null when the user cancelled a dialog. */
  fromCard(id: string, linkedSource?: string) {
    return this.options.track(() => this.run({ id, linkedSource, interactive: true }));
  }

  /** From an agent tool, which cannot answer a dialog. */
  async fromTool(input: TranscribeEpisodeInput): Promise<TranscribeEpisodeResult> {
    const outcome = await this.options.track(() => this.run({
      id: input.projectId,
      sourcePath: input.sourcePath,
      workDirectory: input.workDirectory,
      interactive: false,
    }));
    if (!outcome) throw new Error("회차 전사가 취소됐어요.");
    return outcome;
  }

  private async run(request: EpisodeRequest): Promise<TranscribeEpisodeResult | null> {
    const { store, content, session, transcribe } = this.options;
    session.assertWritable();
    if (this.running) throw new Error("다른 회차 원본을 전사 중이에요.");
    this.running = true;
    try {
      const project = (await store.load()).projects.find(p => p.id === request.id);
      if (!project || !isYoutubeEpisode(project)) throw refused("유튜브 회차 카드를 선택해 주세요.");
      let source: string;
      if (request.linkedSource !== undefined) {
        const checked = await content.resolveMedia(request.id, request.linkedSource);
        if (checked.role !== "footage" || !checked.info.isFile()) throw refused("연결된 촬영 원본을 선택해 주세요.");
        source = checked.path;
      } else if (request.sourcePath !== undefined) {
        source = await realpath(request.sourcePath);
      } else if (request.interactive) {
        const picked = await this.options.chooseSource();
        if (!picked) return null;
        source = await realpath(picked);
      } else {
        const videos = (project.resources ?? []).filter(r => r.role === "footage" && isEpisodeVideo(r.path));
        if (videos.length === 0) throw refused("이 회차 카드에 연결된 영상 원본이 없어요. sourcePath를 지정하거나 원본을 먼저 연결해 주세요.");
        if (videos.length > 1) throw refused("이 회차 카드에 영상 원본이 여러 개예요. sourcePath를 지정해 주세요.");
        source = await realpath(videos[0].path);
      }
      if (!isEpisodeVideo(source)) throw refused("MOV, MP4 또는 M4V 촬영 원본을 선택해 주세요.");
      let directory = request.workDirectory ? await realpath(request.workDirectory) : episodeWorkDir(source);
      if (!directory) {
        if (!request.interactive) {
          throw refused("작업 폴더를 자동으로 찾을 수 없어요(EPxx/source 구조가 아님). workDirectory를 지정해 주세요.");
        }
        const picked = await this.options.chooseWorkDirectory(path.dirname(source));
        if (!picked) return null;
        directory = await realpath(picked);
      }
      const result = await transcribeEpisode(source, directory);
      // The shared OpenAI credit (feature episode-transcript). Whisper word times stay the timing source.
      const api = await attachApiTranscript({ source, cache: result.cache,
        work: result.directory === directory ? directory : undefined,
        hint: "후라이윤 유튜브 토크. " + project.title, transcribe });
      const dashboard = await store.update(current => {
        const card = current.projects.find(p => p.id === request.id);
        if (!card) throw new Error("전사 중 회차 카드가 삭제됐어요. 결과는 작업 폴더에 저장했어요.");
        const resources = card.resources ??= [];
        const file = path.basename(source);
        const outputs = episodeFiles.map(name => ({ role: "document" as const,
          label: file + " · " + name, path: path.join(result.directory, name) }));
        if (api.status !== "skipped") outputs.push(...apiFiles.map(name => ({ role: "document" as const,
          label: file + " · " + name, path: path.join(api.directory, name) })));
        for (const item of [{ role: "footage" as const, label: file, path: source }, ...outputs]) {
          if (!resources.some(r => r.path === item.path && r.role === item.role)) resources.push(item);
        }
        return current;
      });
      this.options.changed(dashboard);
      return {
        projectId: request.id,
        sourcePath: source,
        directory: result.directory,
        reused: result.reused,
        files: episodeFiles.map(name => path.join(result.directory, name)),
        api: api.status === "skipped"
          ? api
          : { ...api, files: apiFiles.map(name => path.join(api.directory, name)) },
      };
    } finally { this.running = false; }
  }
}
