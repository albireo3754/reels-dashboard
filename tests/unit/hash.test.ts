import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sha256File, sha256Hex } from "../../src/shared/node/hash";

test("sha256File hashes the file bytes as one digest across chunks", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "reels-hash-"));
  try {
    const file = path.join(dir, "media.bin");
    const bytes = Buffer.alloc(3 * 1024 * 1024 + 7);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 0xff;
    await writeFile(file, bytes);
    const expected = createHash("sha256").update(bytes).digest("hex");
    assert.equal(await sha256File(file), expected);
    assert.equal(await sha256File(file), sha256Hex(bytes));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sha256File handles an empty file and rejects a missing one", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "reels-hash-"));
  try {
    const empty = path.join(dir, "empty.bin");
    await writeFile(empty, "");
    assert.equal(await sha256File(empty), sha256Hex(Buffer.alloc(0)));
    await assert.rejects(sha256File(path.join(dir, "missing.bin")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sha256File supports abort signals", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "reels-hash-"));
  try {
    const file = path.join(dir, "signal.bin");
    await writeFile(file, "hello");
    const active = new AbortController();
    assert.equal(await sha256File(file, { signal: active.signal }), sha256Hex("hello"));
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(sha256File(file, { signal: aborted.signal }), { name: "AbortError" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
