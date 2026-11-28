import type { SpeakerRole, Transcript, TranscriptSegment } from "./types.js";

/**
 * The segment that overlaps `[start, end)` the most, restricted to `speaker` when given
 * (a diarized label is mapped through `speakerMap` first). Returns null when nothing overlaps,
 * so callers own the wording of their own issue or null.
 */
export function bestTranscriptOverlap(
  transcript: Transcript,
  start: number,
  end: number,
  speaker?: SpeakerRole | string,
): { segment: TranscriptSegment; overlap: number } | null {
  let best: TranscriptSegment | null = null;
  let bestOverlap = 0;
  for (const segment of transcript.segments) {
    const role = transcript.speakerMap[segment.speaker] ?? segment.speaker;
    if (speaker && role !== speaker) continue;
    const overlap = Math.min(end, segment.end) - Math.max(start, segment.start);
    if (overlap > bestOverlap) {
      best = segment;
      bestOverlap = overlap;
    }
  }
  return best ? { segment: best, overlap: bestOverlap } : null;
}
