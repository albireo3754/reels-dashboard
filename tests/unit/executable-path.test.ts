import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  resolveExecutable,
  searchDirs,
  userBinDirs,
} from "../../src/shared/node/executable-path";

const HOME = "/Users/fixture";

test("the tool search keeps the caller's PATH first and adds existing user folders once", () => {
  const emptyEntryMeaningWorkingFolder = "";
  const dirs = searchDirs(
    { PATH: ["/usr/bin", emptyEntryMeaningWorkingFolder, "/bin", path.join(HOME, ".local/bin")].join(":") },
    HOME,
    (dir) => dir === "/opt/homebrew/bin" || dir === path.join(HOME, ".local/bin"),
  );
  assert.deepEqual(dirs, [
    "/usr/bin",
    "/bin",
    path.join(HOME, ".local/bin"),
    "/opt/homebrew/bin",
  ]);
});

test("every user install folder the app knows about is considered when it exists", () => {
  const dirs = searchDirs({ PATH: "/usr/bin:/bin" }, HOME, () => true);
  for (const dir of userBinDirs(HOME)) assert.ok(dirs.includes(dir), dir);
  assert.equal(new Set(dirs).size, dirs.length);
});

test("resolveExecutable finds a command in the first folder that has it", () => {
  const dirs = ["/opt/homebrew/bin", "/usr/bin"];
  assert.equal(
    resolveExecutable("ffmpeg", dirs, (file) => file === "/usr/bin/ffmpeg"),
    "/usr/bin/ffmpeg",
  );
  assert.equal(resolveExecutable("ffprobe", dirs, () => false), undefined);
  const callersOwnFile = "/tmp/fake/ffmpeg";
  assert.equal(resolveExecutable(callersOwnFile, dirs, () => false), callersOwnFile);
});
