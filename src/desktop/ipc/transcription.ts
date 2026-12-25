import { app, dialog, shell } from "electron";
import { realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { callShortsSource } from "../../backend/transcription/call-shorts";
import { meetingContext } from "../../backend/transcription/meeting-notes";
import { callNotesPrefixSchema, recentNotesRecordings, withImportedCallNotes } from "../../backend/transcription/notes-recordings";
import { transcribeLocalCallRecordings } from "../../engine/speech/call-shorts-local-stt";
import { channels } from "../../middleware/ipc/channels";
import { liveWindow } from "../lifecycle/shutdown";
import type { Handle, IpcContext } from "./register";

export function registerTranscription(handle: Handle, {
  meeting, episodeTranscription, root, paths, fixture, backgroundQA, window,
}: IpcContext) {
  if (fixture) return;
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

  if (!episodeTranscription) return;
  handle(channels.episodeTranscription.run, async (id: string, linkedSource?: string) => {
    const outcome = await episodeTranscription.fromCard(id, linkedSource);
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
}
