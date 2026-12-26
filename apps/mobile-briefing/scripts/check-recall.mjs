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
  const id = randomUUID(),
    other = randomUUID();
  const list = "/api/recall",
    macList = "/api/bridge/recall";
  const route = list + "/" + id,
    mac = macList + "/" + id;
  const send = (path, method, data, headers) =>
    api(path, { method, headers, body: JSON.stringify(data) });
  assert.equal((await api(route)).status, 401);
  assert.equal((await api(list)).status, 401);
  assert.equal((await api(list + "/draft", { headers: user })).status, 404);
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
  // Draft photos: only the Mac writes, only image types, and a new draft drops photos it no longer shows.
  const hash = "ab".repeat(32), gone = "cd".repeat(32);
  const photo = (h, headers, type = "image/png") => api(mac + "/image/" + h, { method: "PUT", headers: { ...headers, "content-type": type }, body: new Uint8Array([1, 2, 3]) });
  assert.equal((await photo(hash, user)).status, 401);
  assert.equal((await photo(hash, auth, "text/html")).status, 415);
  assert.equal((await photo(hash, auth)).status, 200);
  assert.equal((await photo(gone, auth)).status, 200);
  const shown = await api(route + "/image/" + hash, { headers: user });
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await shown.arrayBuffer())], [1, 2, 3]);
  assert.equal((await api(route + "/image/" + hash)).status, 401);
  assert.equal((await send(mac + "/draft", "PUT", { task: "a", blocks: [{ text: "사진", src: route + "/image/" + hash }] }, auth)).status, 200);
  assert.equal((await api(route + "/image/" + gone, { headers: user })).status, 404);
  assert.equal((await api(route + "/image/" + hash, { headers: user })).status, 200);
  // A second waiting draft is listed beside the first; the phone sees no note text in the list.
  assert.equal(
    (await send(macList + "/" + other, "PUT", { ...state, task: "b", title: "second", projectId: "content:b" }, { ...auth, "if-match": "new" })).status,
    200,
  );
  const listed = (await (await api(list, { headers: user })).json()).items;
  assert.deepEqual(listed.map((item) => item.title), ["sample", "second"]);
  assert.deepEqual(listed[0], { id, task: "a", title: "sample", projectId: "", noteChars: note.text.length, pending: false, closed: false });
  assert.equal((await send(list + "/" + other, "POST", { task: "b", revision: "first", id: randomUUID(), text: "두 번째 글 메모" }, user)).status, 202);
  assert.equal((await (await api(route, { headers: user })).json()).pending, undefined);
  // The Mac removes a draft that left the recall step, but never one holding an untaken note.
  assert.equal((await api(macList + "/" + other, { method: "DELETE", headers: auth })).status, 409);
  assert.equal((await api(mac, { method: "DELETE", headers: user })).status, 401);
  assert.equal((await api(mac, { method: "DELETE", headers: auth })).status, 200);
  assert.equal(await (await api(route, { headers: user })).json(), null);
  assert.equal(await (await api(route + "/draft", { headers: user })).json(), null);
  assert.equal((await api(route + "/image/" + hash, { headers: user })).status, 404);
  assert.deepEqual((await (await api(macList, { headers: auth })).json()).items.map((item) => item.id), [other]);
  console.log("recall auth, write, replay, CAS, acknowledgement, photos, list and removal OK");
} finally {
  await worker.dispose();
}
