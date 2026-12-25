import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, stat, symlink, writeFile, lstat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isPrivateDirectory,
  isPrivateFile,
  ownedByCurrentUser,
  readPrivateFile,
} from "../../src/shared/node/private-file";

async function privateFile(body = "SECRET=1\n"): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "reels-private-"));
  const file = path.join(dir, "credential.env");
  await writeFile(file, body, { mode: 0o600 });
  await chmod(file, 0o600);
  return { dir, file };
}

test("a regular file only the owner can read or write is private", async () => {
  const { dir, file } = await privateFile();
  try {
    const info = await lstat(file);
    assert.equal(ownedByCurrentUser(info), true);
    assert.equal(isPrivateFile(info), true);
    assert.equal(isPrivateFile(info, 1024), true);
    // The size cap is part of the check: a larger file could be someone else's content.
    assert.equal(isPrivateFile(info, 4), false);
    assert.equal(isPrivateDirectory(info), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("group or other permission bits make a file or folder not private", async () => {
  const { dir, file } = await privateFile();
  try {
    for (const mode of [0o640, 0o604, 0o644, 0o660]) {
      await chmod(file, mode);
      assert.equal(isPrivateFile(await lstat(file)), false, `mode ${mode.toString(8)}`);
    }
    await chmod(dir, 0o750);
    assert.equal(isPrivateDirectory(await lstat(dir)), false);
    await chmod(dir, 0o700);
    assert.equal(isPrivateDirectory(await lstat(dir)), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("readPrivateFile returns the text and refuses a link, loose mode or an oversized file", async () => {
  const { dir, file } = await privateFile("OPENAI_API_KEY=sk-test\n");
  const link = path.join(dir, "link.env");
  try {
    assert.equal(await readPrivateFile(file, 4096), "OPENAI_API_KEY=sk-test\n");
    await symlink(file, link);
    // `stat` would follow the link to the private file; the reader must not.
    assert.equal(isPrivateFile(await stat(link)), true);
    await assert.rejects(readPrivateFile(link, 4096));
    await chmod(file, 0o644);
    await assert.rejects(readPrivateFile(file, 4096));
    await chmod(file, 0o600);
    await assert.rejects(readPrivateFile(file, 4));
    await assert.rejects(readPrivateFile(path.join(dir, "absent.env"), 4096), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
