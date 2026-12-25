import { app, dialog, shell } from "electron";
import { appendFile, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { callShortsSource } from "../../backend/transcription/call-shorts";
import { attachApiTranscript, apiFiles } from "../../backend/transcription/episode-api-transcript";
import { transcribeEpisode, episodeFiles, episodeWorkDir } from "../../backend/transcription/episode-transcription";
import { meetingContext } from "../../backend/transcription/meeting-notes";
import { callNotesPrefixSchema, recentNotesRecordings, withImportedCallNotes } from "../../backend/transcription/notes-recordings";
import { isYoutubeEpisode, isEpisodeVideo } from "../../domain/transcription/episode-transcription";
import type { TranscriptionPort } from "../../domain/transcription/transcription";
import { transcribeLocalCallRecordings } from "../../engine/speech/call-shorts-local-stt";
import { channels, events } from "../../middleware/ipc/channels";
import { liveWindow } from "../lifecycle/shutdown";
import type { Handle, IpcContext } from "./register";

/** Returns the episode transcription that the agent tools use; only a real macOS run has one. */
export function registerTranscription(handle: Handle, {
  activity, store, agentSession, contentLibrary, meeting, root, paths, fixture, backgroundQA, window, emit,
  shutdown,
}: IpcContext) {
  if (fixture) return undefined;
  const shorts = callShortsSource(
    paths.sourceFolder,
    root,
    paths.ffprobe,
    !backgroundQA && process.env.REELS_NOTES_AUTOMATION_DISABLED !== "1" && process.platform === "darwin",
  );
  app.once("will-quit", shorts.stop);
  handle(channels.callShorts.status, shorts.status);
  handle(channels.meetingNotes.transcribe, async (raw: unknown) => {
    const context = meetingContext.parse(raw);
    const host = liveWindow(window());
    if (!host) return null;
    const result = await dialog.showOpenDialog(host, {
      title: "OpenAI로 전사할 음성·영상",
      properties: ["openFile"],
      filters: [{ name: "음성·영상", extensions: ["wav", "m4a", "mp3", "mp4", "mov", "m4v", "webm", "ogg", "flac"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return meeting.transcribe(result.filePaths[0], context);
  });
  handle(channels.meetingNotes.summarize, (input: unknown) => meeting.summarize(input));

  if (process.platform !== "darwin") return undefined;
  let transcribingEpisode = false;
  // QA only (`tests/electron/episode-api-transcript.spec.ts`): the file holds what OpenAI
  // would return, so the card flow runs without credits or network, and each call is
  // recorded in `<file>.calls` for the test to read.
  const apiFixture = process.env.REELS_EPISODE_API_FIXTURE;
  const transcribeSource = apiFixture
    ? async () => {
        await appendFile(apiFixture + ".calls", "called\n");
        return { provider: "openai" as const, text: (await readFile(apiFixture, "utf8")).trim() };
      }
    : (file: string, context: string) => meeting.transcribe(file, context, "episode-transcript");
  const transcribeEpisodeCard = async (options: {
    id: string;
    linkedSource?: string;
    sourcePath?: string;
    workDirectory?: string;
    interactive: boolean;
  }) => {
    agentSession.assertWritable();
    if (transcribingEpisode) throw new Error("다른 회차 원본을 전사 중이에요.");
    transcribingEpisode = true;
    try {
      const project = (await store.load()).projects.find(p => p.id === options.id);
      if (!project || !isYoutubeEpisode(project)) throw new Error("유튜브 회차 카드를 선택해 주세요.");
      let source: string;
      if (options.linkedSource !== undefined) {
        const checked = await contentLibrary.resolveMedia(options.id, options.linkedSource);
        if (checked.role !== "footage" || !checked.info.isFile()) throw new Error("연결된 촬영 원본을 선택해 주세요.");
        source = checked.path;
      } else if (options.sourcePath !== undefined) {
        source = await realpath(options.sourcePath);
      } else if (options.interactive) {
        const picked = await dialog.showOpenDialog(window(), { title: "회차에 연결하고 전사할 촬영 원본",
          properties: ["openFile"], filters: [{ name: "촬영 영상", extensions: ["mov", "mp4", "m4v"] }] });
        if (picked.canceled || !picked.filePaths[0]) return null;
        source = await realpath(picked.filePaths[0]);
      } else {
        const videos = (project.resources ?? []).filter(r => r.role === "footage" && isEpisodeVideo(r.path));
        if (videos.length === 0) throw new Error("이 회차 카드에 연결된 영상 원본이 없어요. sourcePath를 지정하거나 원본을 먼저 연결해 주세요.");
        if (videos.length > 1) throw new Error("이 회차 카드에 영상 원본이 여러 개예요. sourcePath를 지정해 주세요.");
        source = await realpath(videos[0].path);
      }
      if (!isEpisodeVideo(source)) throw new Error("MOV, MP4 또는 M4V 촬영 원본을 선택해 주세요.");
      let directory = options.workDirectory ? await realpath(options.workDirectory) : episodeWorkDir(source);
      if (!directory) {
        if (!options.interactive) {
          throw new Error("작업 폴더를 자동으로 찾을 수 없어요(EPxx/source 구조가 아님). workDirectory를 지정해 주세요.");
        }
        const picked = await dialog.showOpenDialog(window(), { title: "이 회차의 전사 결과를 저장할 작업 폴더",
          defaultPath: path.dirname(source), properties: ["openDirectory", "createDirectory"] });
        if (picked.canceled || !picked.filePaths[0]) return null;
        directory = await realpath(picked.filePaths[0]);
      }
      const result = await transcribeEpisode(source, directory);
      // The shared OpenAI credit (feature episode-transcript). Whisper word times stay the timing source.
      const api = await attachApiTranscript({ source, cache: result.cache,
        work: result.directory === directory ? directory : undefined,
        hint: "후라이윤 유튜브 토크. " + project.title, transcribe: transcribeSource });
      const dashboard = await store.update(current => {
        const card = current.projects.find(p => p.id === options.id);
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
      emit(events.dashboardChanged, dashboard);
      return {
        projectId: options.id,
        sourcePath: source,
        directory: result.directory,
        reused: result.reused,
        files: episodeFiles.map(name => path.join(result.directory, name)),
        api: api.status === "skipped"
          ? api
          : { ...api, files: apiFiles.map(name => path.join(api.directory, name)) },
      };
    } finally { transcribingEpisode = false; }
  };
  const executeEpisodeTranscription = (options: Parameters<typeof transcribeEpisodeCard>[0]) =>
    activity.run(() => transcribeEpisodeCard(options));
  const transcribeForAgent: TranscriptionPort["transcribeEpisode"] = async (input) => {
    const outcome = await shutdown.track(() => executeEpisodeTranscription({
      id: input.projectId,
      sourcePath: input.sourcePath,
      workDirectory: input.workDirectory,
      interactive: false,
    }));
    if (!outcome) throw new Error("회차 전사가 취소됐어요.");
    return outcome;
  };
  handle(channels.episodeTranscription.run, async (id: string, linkedSource?: string) => {
    const outcome = await executeEpisodeTranscription({ id, linkedSource, interactive: true });
    if (!outcome) return null;
    return {
      directory: outcome.directory,
      reused: outcome.reused,
      api: outcome.api.status === "skipped"
        ? outcome.api
        : { status: outcome.api.status, directory: outcome.api.directory },
    };
  });

  const notesRoot = path.join(os.homedir(), "Library/Group Containers/group.com.apple.notes");
  const notesOutput = path.join(root, "call-shorts-notes");
  let runningNotes = false;
  handle(channels.callShorts.previewNotes, async (prefix: unknown) =>
    (await recentNotesRecordings(notesRoot, callNotesPrefixSchema.parse(prefix)))
      .map(({ id, createdAt, available }) => ({ id, createdAt, available })));
  handle(channels.callShorts.transcribeNotes, async (selection: unknown) => {
    if (runningNotes) throw new Error("다른 녹음을 전사 중이에요.");
    runningNotes = true;
    try { return await withImportedCallNotes(notesRoot, notesOutput, selection, transcribeLocalCallRecordings); }
    finally { runningNotes = false; }
  });
  handle(channels.callShorts.revealNotesOutput, async () => {
    const expected = path.join(await realpath(root), "call-shorts-notes");
    const found = await realpath(notesOutput).catch(() => "");
    if (found !== expected || await shell.openPath(found))
      throw new Error("로컬 전사 폴더를 열 수 없어요.");
  });

  return transcribeForAgent;
}
