import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Miniflare } from "miniflare";
const root = path.resolve("dist/server");
const config = JSON.parse(
  await readFile(path.join(root, "wrangler.json"), "utf8"),
);
const files = await readdir(root, { recursive: true });
const modules = [
  config.main,
  ...files.filter((f) => f !== config.main && f.endsWith(".js")),
].map((f) => ({ type: "ESModule", path: path.join(root, f) }));
const key = randomUUID();
const worker = new Miniflare({
  host: "127.0.0.1",
  modules,
  modulesRoot: root,
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags,
  assets: {
    directory: path.resolve(root, config.assets.directory),
    routerConfig: { has_user_worker: true },
  },
  d1Databases: ["DB"],
  r2Buckets: ["BUCKET"],
  bindings: { BRIDGE_SECRET: key },
});
try {
  await worker.ready;
  const api = (path, init = {}) =>
    worker.dispatchFetch("https://brief.test" + path, init);
  const auth = {
    "x-reels-bridge-key": key,
    "content-type": "application/json",
  };
  const user = {
    "oai-authenticated-user-id": "test-owner",
    "oai-authenticated-user-email": "test@example.test",
    "content-type": "application/json",
    origin: "https://brief.test",
  };
  const route = "/api/recall",
    mac = "/api/bridge/recall";
  const send = (path, method, data, headers) =>
    api(path, { method, headers, body: JSON.stringify(data) });
  assert.equal((await api(route)).status, 401);
  assert.equal((await api(mac, { headers: user })).status, 401);
  const page = await api("/recall", { headers: user });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /사진과 글을 불러오는/);
  const large = { task: "a", blocks: [{ src: "A".repeat(4200000) }] };
  assert.equal((await send(mac + "/draft", "PUT", large, auth)).status, 200);
  assert.equal(
    (await (await api(route + "/draft", { headers: user })).json()).blocks[0]
      .src.length,
    4200000,
  );
  const state = {
    task: "a",
    revision: "first",
    noteLength: 0,
    text: "",
    title: "sample",
  };
  assert.equal(
    (await send(mac, "PUT", state, { ...auth, "if-match": "new" })).status,
    200,
  );
  const tag = (await api(mac, { headers: auth })).headers.get("etag");
  const note = {
    task: "a",
    revision: "first",
    id: randomUUID(),
    text: "고리에서 카드를 뺐어요.",
  };
  assert.equal(
    (await send(route, "POST", note, { ...user, origin: "https://else.test" }))
      .status,
    403,
  );
  assert.equal((await send(route, "POST", note, user)).status, 202);
  assert.equal((await send(route, "POST", note, user)).status, 200);
  assert.equal(
    (await send(route, "POST", { ...note, id: randomUUID() }, user)).status,
    409,
  );
  assert.equal(
    (await send(mac, "PUT", state, { ...auth, "if-match": tag })).status,
    409,
  );
  const queued = await api(mac, { headers: auth });
  assert.equal((await queued.json()).pending.text, note.text);
  assert.equal(
    (
      await send(
        mac,
        "PUT",
        { ...state, ack: note.id, text: note.text },
        { ...auth, "if-match": queued.headers.get("etag") },
      )
    ).status,
    200,
  );
  assert.equal(
    (await (await api(route, { headers: user })).json()).text,
    note.text,
  );
  console.log("recall auth, write, replay, CAS and acknowledgement OK");
} finally {
  await worker.dispose();
}
