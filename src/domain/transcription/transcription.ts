import { z } from "zod";
import type { ApiCredit, CreditProvider } from "../credit/api-credit";
import { absolutePathSchema } from "../../shared/lib/path-schema";

const absolutePath = absolutePathSchema();

export const transcribeAudioInput = z.strictObject({
  filePath: absolutePath.describe(
    "Absolute path to a local audio/video file (.wav, .m4a, .mp3, .mp4, .mov, .m4v, .webm, .ogg, .flac, up to 2 hours).",
  ),
  context: z
    .string()
    .trim()
    .max(4_000)
    .optional()
    .describe("Optional short context or proper-noun hints (first 180 chars are sent to OpenAI gpt-transcribe)."),
  feature: z
    .enum(["meeting-notes", "episode-transcript"])
    .optional()
    .describe("Shared API credit feature ledger ID (defaults to meeting-notes)."),
  outputPath: absolutePath
    .optional()
    .describe("Optional absolute path for a new file to save the transcript text (never overwrites existing files)."),
});
export type TranscribeAudioInput = z.infer<typeof transcribeAudioInput>;

export const transcribeEpisodeInput = z.strictObject({
  projectId: z
    .string()
    .min(1)
    .max(200)
    .describe("YouTube episode content project ID (e.g. content:firyoon-ep05)."),
  sourcePath: absolutePath
    .optional()
    .describe("Optional absolute path to the source video (.mov/.mp4/.m4v). Defaults to the single linked video footage on the card."),
  workDirectory: absolutePath
    .optional()
    .describe("Optional absolute path to the work directory. Defaults to EPxx/work when source is under EPxx/source."),
});
export type TranscribeEpisodeInput = z.infer<typeof transcribeEpisodeInput>;

export type TranscribeAudioResult = {
  provider: CreditProvider | "codex-session";
  text: string;
  /** The provider answered but heard no speech; `text` is "" and no `outputPath` file is written. */
  empty?: true;
  outputPath?: string;
};

export type TranscribeEpisodeResult = {
  projectId: string;
  sourcePath: string;
  directory: string;
  reused: boolean;
  files: string[];
  api:
    | { status: "added" | "reused"; directory: string; files: string[] }
    | { status: "skipped"; reason: string };
};

export interface TranscriptionPort {
  credits(): Promise<ApiCredit[]>;
  transcribeAudio(input: TranscribeAudioInput): Promise<TranscribeAudioResult>;
  transcribeEpisode(input: TranscribeEpisodeInput): Promise<TranscribeEpisodeResult>;
}
