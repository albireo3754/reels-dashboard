import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sendNative } from "../../src/engine/native/photosindex";

// macOS attributes the embedded PhotosIndex helper's Photos request to the app that contains it. Without
// a usage description in the app's own Info.plist, TCC kills the helper instead of showing the prompt.
test("The packaged app itself declares why it reads Photos", async () => {
  const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8"));
  const text = manifest.build.mac.extendInfo.NSPhotoLibraryUsageDescription;
  assert.equal(typeof text, "string");
  assert.ok(text.trim().length > 0);
});

test("A helper that exits before answering is reported with a code and a next step", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "ph-"));
  const socketPath = path.join(dir, "s.sock");
  const server = createServer((socket) => socket.once("data", () => socket.end()));
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  try {
    await assert.rejects(sendNative(socketPath, "authorize", {}), (error: Error & { code?: string }) => {
      assert.equal(error.code, "NATIVE_DISCONNECTED");
      assert.match(error.message, /사진 도우미/);
      assert.match(error.message, /다시 시도/);
      return true;
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
