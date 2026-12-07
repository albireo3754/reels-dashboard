import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  draftBridgePath,
  draftCardUrl,
  draftCopyBytes,
  draftCopyPart,
  draftCoverPath,
  draftEtag,
  draftLimits,
  draftPath,
  draftRevision,
  draftRevisionFromDigests,
  draftRevisionFromEtag,
  draftVideoPath,
  isDraftRevision,
  looksLikeMp4,
  sha256Hex,
  sniffDraftCover,
} from "../../packages/briefing/model";

const video = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const copy = "캡션\n#초안";
const sha = (value: Uint8Array | string) => createHash("sha256").update(value).digest("hex");

// The Worker and the CLI both check these fixed values: a change here is a contract change.
test("draft revision matches the fixed vectors and node:crypto", async () => {
  assert.equal(await sha256Hex(video), "c43403fe022af967a0b859d3e14ea12d6633f4c8ad475816b0c55d85896e8e35");
  assert.equal(await sha256Hex(video.buffer), sha(video));
  assert.equal(
    await draftRevision({ video }),
    "3ad7a5eb590a7d8e95bb9b3bc477d410349c93b3057d19a6625373ceed831554",
  );
  assert.equal(
    await draftRevision({ video, cover, copy }),
    "09595aa56ec05ea3c8ae0a0a13660e1a8839e235d04c6e6638bc12620be8418f",
  );
  assert.equal(
    await draftRevision({ video, cover, copy }),
    sha(`briefing-draft-v1\n${sha(video)}\n${sha(cover)}\n${sha(copy)}\n`),
  );
  assert.equal(
    await draftRevisionFromDigests({ video: sha(video), cover: sha(cover), copy: sha(copy) }),
    await draftRevision({ video, cover, copy }),
  );
});

test("draft revision: blank copy is no copy, every part and its slot count", async () => {
  const base = await draftRevision({ video });
  assert.equal(await draftRevision({ video, copy: "" }), base);
  assert.equal(await draftRevision({ video, copy: null, cover: null }), base);
  assert.equal(await draftRevision({ video, copy: new Uint8Array() }), base);
  assert.equal(draftCopyBytes(""), null);
  assert.equal(draftCopyBytes(new ArrayBuffer(0)), null);
  assert.notEqual(await draftRevision({ video, copy: " " }), base);
  // Text and its UTF-8 bytes are the same copy; CRLF is another one (why copy travels as a file part).
  assert.equal(await draftRevision({ video, copy: new TextEncoder().encode(copy) }), await draftRevision({ video, copy }));
  assert.notEqual(await draftRevision({ video, copy: copy.replace("\n", "\r\n") }), await draftRevision({ video, copy }));
  assert.deepEqual(draftCopyPart, { type: "text/plain;charset=utf-8", fileName: "copy.md" });
  assert.notEqual(await draftRevision({ video, copy }), await draftRevision({ video, copy: copy + "\n" }));
  // The same bytes as cover or as copy are different drafts.
  const text = new TextEncoder().encode(copy);
  assert.notEqual(await draftRevision({ video, cover: text }), await draftRevision({ video, copy }));
  // A view into a larger buffer hashes only its own bytes.
  const padded = new Uint8Array([9, ...video, 9]).subarray(1, 1 + video.length);
  assert.equal(await draftRevision({ video: padded }), base);
  await assert.rejects(draftRevisionFromDigests({ video: "abc" }), /INVALID_DIGEST/);
  await assert.rejects(draftRevisionFromDigests({ video: sha(video), cover: "-" }), /INVALID_DIGEST/);
});

test("draft paths, etags and limits", () => {
  const id = "content:sample-card";
  const revision = "a".repeat(64);
  assert.equal(draftBridgePath(id), "/api/bridge/drafts/content%3Asample-card");
  assert.equal(draftPath("한글/카드 1"), "/api/drafts/%ED%95%9C%EA%B8%80%2F%EC%B9%B4%EB%93%9C%201");
  assert.equal(draftVideoPath(id), "/api/drafts/content%3Asample-card/video");
  assert.equal(draftVideoPath(id, revision), "/api/drafts/content%3Asample-card/video?v=" + revision);
  assert.equal(draftCoverPath(id, revision), "/api/drafts/content%3Asample-card/cover?v=" + revision);
  assert.equal(draftCardUrl("https://example.chatgpt.site/any/path", id), "https://example.chatgpt.site/?content=content%3Asample-card");
  assert.equal(draftRevisionFromEtag(draftEtag(revision)), revision);
  for (const header of [revision, '"' + revision, 'W/"' + revision + '"', '"' + "A".repeat(64) + '"', "*", "", null, undefined])
    assert.equal(draftRevisionFromEtag(header), null);
  assert.equal(isDraftRevision(revision), true);
  assert.equal(isDraftRevision(revision.slice(1)), false);
  assert.deepEqual(draftLimits, { videoBytes: 33554432, coverBytes: 2097152, copyBytes: 65536 });
});

test("draft media sniffing", () => {
  assert.equal(looksLikeMp4(video), true);
  assert.equal(looksLikeMp4(video.subarray(0, 11)), false);
  assert.equal(looksLikeMp4(cover), false);
  assert.equal(sniffDraftCover(cover), "image/jpeg");
  assert.equal(sniffDraftCover(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "image/png");
  assert.equal(sniffDraftCover(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(sniffDraftCover(new TextEncoder().encode("RIFF\0\0\0\0WAVEfmt ")), null);
  assert.equal(sniffDraftCover(new TextEncoder().encode("GIF89a")), null);
  assert.equal(sniffDraftCover(new Uint8Array()), null);
});
