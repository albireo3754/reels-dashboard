import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { transcribeEpisode } from "../../src/backend/transcription/episode-transcription";

// The desktop e2e drives the card; this keeps the QA fixture branch itself honest on any OS.
const names = ["transcript.json", "words.json", "transcript.md"];

test("QA 전사 대체 자료는 같은 원본 버전 폴더에 쓰고 작업 폴더에 연결하며 다시 쓰지 않는다", async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "episode-stt-fixture-")));
  const previous = process.env.REELS_EPISODE_STT_FIXTURE;
  try {
    const fixture = path.join(root, "fixture");
    const work = path.join(root, "EP07", "work");
    const source = path.join(root, "EP07", "source", "sample.mov");
    await mkdir(fixture, { recursive: true });
    await mkdir(work, { recursive: true });
    await mkdir(path.dirname(source), { recursive: true });
    await writeFile(source, "synthetic footage");
    for (const name of names) await writeFile(path.join(fixture, name), `fixture ${name}\n`);
    process.env.REELS_EPISODE_STT_FIXTURE = fixture;

    const first = await transcribeEpisode(source, work);
    assert.equal(first.reused, false);
    assert.equal(first.directory, work);
    assert.ok(first.cache.startsWith(path.join(work, "원본전사") + path.sep));
    for (const name of names) {
      assert.equal((await readFile(path.join(work, name), "utf8")), `fixture ${name}\n`);
      assert.equal((await stat(path.join(work, name))).ino, (await stat(path.join(first.cache, name))).ino);
    }

    const again = await transcribeEpisode(source, work);
    assert.equal(again.reused, true);
    assert.equal(again.cache, first.cache);

    // A human-edited canonical file (replaced, not written through the shared inode) is kept.
    await rm(path.join(work, "words.json"));
    await writeFile(path.join(work, "words.json"), "edited\n");
    const kept = await transcribeEpisode(source, work);
    assert.notEqual(kept.directory, work);
    assert.equal(await readFile(path.join(work, "words.json"), "utf8"), "edited\n");
  } finally {
    if (previous === undefined) delete process.env.REELS_EPISODE_STT_FIXTURE;
    else process.env.REELS_EPISODE_STT_FIXTURE = previous;
    await rm(root, { recursive: true, force: true });
  }
});
