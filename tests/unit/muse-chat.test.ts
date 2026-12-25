import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { loadCredentials, saveCredentials } from "muse-client/credentials";
import type { Reply } from "muse-client";
import { MuseChat } from "../../src/backend/workbench/muse-chat";

async function directory(t: TestContext, paired = true) {
  const path = await mkdtemp(join(tmpdir(), "muse-test-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  if (paired) {
    await writeFile(
      join(path, "identity.json"),
      JSON.stringify({ mac: "02:00:00:00:00:01" }),
    );
    await saveCredentials(
      { deviceId: "fixture", accessToken: "initial", refreshToken: "fixture" },
      path,
    );
  }
  return path;
}

function reply(messageId: string, text: string, bound = true): Reply {
  return { type: "reply", messageId, text, bound, done: true, streamed: "" };
}

test("Muse rejects malformed and unpaired requests before connecting", async (t) => {
  const muse = new MuseChat(await directory(t, false), async () =>
    assert.fail("unexpected connection"),
  );
  assert.equal(await muse.paired(), false);
  for (const value of [null, {}, " ", "x".repeat(8001)]) {
    assert.equal(await muse.send(value, assert.fail), "invalid");
  }
  assert.equal(await muse.send("hello", assert.fail), "unpaired");
});

test("Muse replaces snapshots, ignores unrelated chat and saves refreshed credentials", async (t) => {
  const path = await directory(t);
  const received: string[] = [];
  let closed = 0;
  const muse = new MuseChat(path, async ({ credentials, onCredentials }) => {
    await onCredentials?.({ ...credentials, accessToken: "rotated" });
    return {
      async *chat(text) {
        assert.equal(text, "안녕");
        yield reply("a", "안");
        yield reply("other", "another client", false);
        yield reply("a", "안녕하세요");
        yield reply("b", "반가워요");
      },
      close() {
        closed++;
      },
    };
  });
  assert.equal(await muse.paired(), true);
  const pending = muse.send(" 안녕 ", (value) => received.push(value));
  assert.equal(await muse.send("duplicate", assert.fail), "busy");
  assert.equal(await pending, "complete");
  assert.deepEqual(received, ["안", "안녕하세요", "안녕하세요\n\n반가워요"]);
  assert.equal((await loadCredentials(path)).accessToken, "rotated");
  assert.equal(closed, 1);
});

test("Muse stops listening, never retries, and hides transport errors", async (t) => {
  const path = await directory(t);
  let sent = 0;
  let closed = 0;
  const muse = new MuseChat(path, async () => ({
    async *chat(_text, options) {
      sent++;
      yield reply("a", "partial");
      options?.signal?.throwIfAborted();
      throw new Error("internal detail");
    },
    close() {
      closed++;
    },
  }));
  assert.equal(await muse.send("one", () => muse.stop()), "stopped");
  assert.equal(await muse.send("two", () => {}), "interrupted");
  assert.equal(sent, 2);
  assert.equal(closed, 2);
  const offline = new MuseChat(path, async () => {
    throw new Error("internal detail");
  });
  assert.equal(await offline.send("three", assert.fail), "offline");
});
