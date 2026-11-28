import assert from "node:assert/strict";
import { test } from "node:test";
import { bestTranscriptOverlap } from "../src/transcript-overlap.js";
import type { Transcript } from "../src/types.js";

const segment = (start: number, end: number, speaker: string, text: string) => ({
  start,
  end,
  speaker,
  text,
  words: [{ w: text, start, end }],
});

function transcript(): Transcript {
  return {
    language: "ko",
    durationSec: 30,
    backend: "mock",
    model: null,
    diarized: true,
    speakerMap: { S1: "GF", S2: "BF" },
    segments: [
      segment(0, 4, "S1", "여자 첫 발화"),
      segment(4, 8, "S2", "남자 발화"),
      segment(8, 12, "S1", "여자 두 번째"),
    ],
  };
}

test("the segment with the most overlap wins, ties keep the earlier one", () => {
  const value = transcript();
  assert.deepEqual(bestTranscriptOverlap(value, 7, 11), { segment: value.segments[2], overlap: 3 });
  assert.deepEqual(bestTranscriptOverlap(value, 3, 5), { segment: value.segments[0], overlap: 1 });
  assert.deepEqual(bestTranscriptOverlap(value, 6, 10), { segment: value.segments[1], overlap: 2 });
});

test("a role is matched through the diarized speaker map, and no overlap is null", () => {
  const value = transcript();
  assert.deepEqual(bestTranscriptOverlap(value, 5, 7, "BF")?.segment, value.segments[1]);
  assert.deepEqual(bestTranscriptOverlap(value, 5, 7, "GF"), null);
  assert.deepEqual(bestTranscriptOverlap(value, 2, 6, "GF")?.segment, value.segments[0]);
  assert.equal(bestTranscriptOverlap(value, 20, 25), null);
  assert.equal(bestTranscriptOverlap(value, 20, 25, "GF"), null);
});
