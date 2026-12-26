import { z } from "zod";
import { transcribeAudioInput, transcribeEpisodeInput } from "../../../domain/transcription/transcription";
import { requirePort } from "../api/ports";
import { defineTool, toolGroup } from "../model/tool";

export const transcriptionGroup = toolGroup({ summary: "Audio/video transcription (OpenAI API, Whisper) and API credit status.", guide: "transcription" }, {
  reels_get_api_credits: defineTool({
    summary: "OpenAI and Claude key and credit status.",
    description:
      "Check the desktop app's shared OpenAI and Claude API credit status: configured official key readiness, balance observation and exclusiveSpend note (both informational: transcription calls go out whenever the official key is present, with no launch switch and no balance, freshness, expiry or reserve check), reason (blocking: no-key; informational: no-observation, stale-observation, credit-expired), and per-feature state (meeting-notes and episode-transcript transcription are on whenever the key is present; inline-suggest keeps its own REELS_SUGGEST_API provider choice). Never returns API keys or makes network requests. Call this first to diagnose why OpenAI transcription is unavailable.",
    input: z.strictObject({}),
    readOnly: true,
    run: async (ports) => ({ credits: await requirePort(ports, "transcription").credits() }),
  }),
  reels_transcribe_audio: defineTool({
    summary: "Transcribe a file with the OpenAI API.",
    description:
      "Transcribe a local audio or video file (.wav, .m4a, .mp3, .mp4, .mov, .m4v, .webm, .ogg, .flac, up to 2 hours) using Reels Dashboard's built-in OpenAI gpt-transcribe API pipeline. Extracts mono 16kHz audio locally with FFmpeg while stripping video, metadata and original filename, reserves and settles shared OpenAI API credit, and returns the transcript text. Footage with no intelligible speech is not an error: it returns text \"\" with empty: true and writes no outputPath file. A refused call reports the HTTP status and provider error code (e.g. 429 insufficient_quota), so a credit problem is read from that, not guessed. Requires only an official OpenAI API key (check with reels_get_api_credits); there is no launch switch and no balance pre-check. Optional context provides proper-noun hints (first 180 chars sent); optional outputPath saves the transcript to a new file without overwriting existing files.",
    input: transcribeAudioInput,
    readOnly: false,
    effects: { openWorld: true },
    failure: {
      hint: "No command returns a lost transcript. With outputPath the finished text is in that file; without it only a new, paid call returns it.",
    },
    run: (ports, input) => requirePort(ports, "transcription").transcribeAudio(input),
  }),
  reels_transcribe_episode: defineTool({
    summary: "Transcribe a YouTube card's source video.",
    description:
      "Transcribe a YouTube episode card's source video (.mov, .mp4, .m4v) using local mlx_whisper for word-level timestamps (transcript.json, words.json, transcript.md) plus OpenAI gpt-transcribe aligned onto those word timestamps (transcript.api.json, transcript.api.md) when the official OpenAI API key is present, and attach the generated files to the episode card. Reuses per-version cached transcripts and never overwrites existing files. If sourcePath is omitted, uses the single linked video footage on the card; if workDirectory is omitted, infers EPxx/work from EPxx/source. Note: long videos may exceed the 180s MCP/CLI call timeout while continuing in the app; re-calling reuses cached results.",
    input: transcribeEpisodeInput,
    readOnly: false,
    effects: { openWorld: true },
    cli: { ids: { projectId: "content-card" } },
    failure: { state: { command: "get-content", by: "projectId" } },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "transcription").transcribeEpisode(input);
    },
  }),
});
