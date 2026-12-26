import { lstat } from "node:fs/promises";
import type { TranscribeAudioInput, TranscribeAudioResult } from "../../domain/transcription/transcription";
import { codedError } from "../../shared/lib/errors";
import { writeNew } from "./episode-api-transcript";
import type { MeetingNotes } from "./meeting-notes";

/** Transcribes one file and, with `outputPath`, saves the text to a new file. */
export async function transcribeAudio(
  meeting: Pick<MeetingNotes, "transcribe">,
  input: TranscribeAudioInput,
): Promise<TranscribeAudioResult> {
  if (input.outputPath) {
    // Asked before the paid call, not only when the file is written.
    const exists = await lstat(input.outputPath).then(() => true, () => false);
    if (exists) throw codedError("OUTPUT_EXISTS", "outputPath에 이미 파일이 있어요. 기존 파일은 덮어쓰지 않아요.");
  }
  const result = await meeting.transcribe(
    input.filePath,
    input.context ?? "",
    input.feature ?? "meeting-notes",
  );
  // An empty transcript is returned as-is: no file is created for footage without speech.
  if (!input.outputPath || result.empty) return result;
  await writeNew(input.outputPath, result.text + "\n");
  return { ...result, outputPath: input.outputPath };
}
