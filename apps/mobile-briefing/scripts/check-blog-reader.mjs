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

  const route = "/api/blog-reader",
    mac = "/api/bridge/blog-reader";
  const put = (path, headers, body) =>
    api(path, { method: "PUT", headers, body });
  assert.equal((await api(route)).status, 401);
  assert.equal((await api(mac, { headers: user })).status, 401);
  assert.equal((await api("/blog", { headers: user })).status, 200);
  assert.equal((await put(route, user, "{}")).status, 405);
  const body = JSON.stringify({
    id: "demo",
    blocks: [
      { kind: "text", value: "테스트\n두 번째 줄" },
      { kind: "emoji", value: "😋" },
      { kind: "sticker", value: "/icons/app-192.png", width: 80 },
      { kind: "capture", value: "/icons/app-512.png" },
    ],
  });
  const hash = (await import("node:crypto"))
    .createHash("sha256")
    .update(body)
    .digest("hex");
  const arg = "?key=" + hash;
  assert.equal((await put(mac + arg, auth, body)).status, 204);
  assert.equal(await (await api(route + arg, { headers: user })).text(), body);
  const init = { ...auth, "if-match": "new" };
  const index = JSON.stringify({ items: [{ id: "demo", key: hash }] });
  assert.equal((await put(mac, init, index)).status, 204);
  assert.equal((await put(mac, init, index)).status, 412);
  const res = await api(route, { headers: user });
  assert.equal(await res.text(), index);
  assert.equal(
    (await put(mac, { ...auth, "if-match": res.headers.get("etag") }, index))
      .status,
    204,
  );
  const draft = JSON.stringify({
    id: "content:sample",
    blocks: [{kind:"heading",value:"기본찬"}, {kind:"photo",value:"/icons/app-192.png"}],
  });
  const draftKey = (await import("node:crypto")).createHash("sha256").update(draft).digest("hex");
  const review = "?key=" + draftKey + "&review=content%3Asample";
  assert.equal((await put(mac + "?key=" + draftKey, auth, draft)).status, 204);
  assert.equal((await api(route + review)).status, 401);
  assert.equal(await (await api(route + review, {headers:user})).text(), draft);
  assert.equal(await (await api(mac + review, {headers:auth})).text(), draft);
  assert.equal(await (await api(route + arg + "&review=content%3Asample", {headers:user})).text(), body);
  console.log("blog reader OK");
} finally {
  await worker.dispose();
}
