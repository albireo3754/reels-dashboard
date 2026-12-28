import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { YoutubeMetricsStore } from "../../src/backend/insights/youtube-metrics-store";
import { youtubeDuration, youtubeRows } from "../../src/domain/insights/youtube-metrics";

let dir: string;
let token: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "youtube-metrics-"));
  token = path.join(dir, "token.json");
  await writeFile(token, JSON.stringify({ client_id: "id", client_secret: "secret-value", refresh_token: "refresh-value" }));
  await chmod(token, 0o600);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const item = (id: string, privacyStatus: string, channelId = "C1") => ({
  id,
  snippet: { title: `title ${id}`, channelId, publishedAt: "2026-01-02T03:04:05Z" },
  status: { privacyStatus },
  contentDetails: { duration: "PT11M7S" },
  statistics: { viewCount: "0", commentCount: "3" },
});
function api(state: { fail?: boolean; calls: string[] }) {
  return async (url: URL, init: RequestInit) => {
    state.calls.push(`${init.method} ${url.pathname}`);
    if (url.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "access" });
    if (state.fail) return new Response("secret-value leaked by server", { status: 403 });
    if (url.pathname.endsWith("/channels"))
      return Response.json({ items: [{ id: "C1", snippet: { title: "channel" }, contentDetails: { relatedPlaylists: { uploads: "U1" } } }] });
    if (url.pathname.endsWith("/playlistItems"))
      return Response.json({ items: [{ contentDetails: { videoId: "publicvideo" } }, { contentDetails: { videoId: "privatevide" } }] });
    return Response.json({ items: [item("publicvideo", "public"), item("privatevide", "private"), item("otherchanne", "public", "C2")] });
  };
}

test("stores own videos, keeps zero apart from missing, and hides values until public", async () => {
  const state = { calls: [] as string[] };
  const store = new YoutubeMetricsStore(path.join(dir, "app"), api(state));
  await store.connect(token);
  await store.setWatch([{ label: "EP02", videoId: "publicvideo" }, { label: "EP05", videoId: null }, { label: "EP06", videoId: "notyetfound" }]);
  const result = await store.refresh();
  const rows = youtubeRows(result);
  assert.deepEqual(rows.map((r) => [r.label, r.status]), [["EP02", "public"], ["EP05", "pending_upload"], ["EP06", "pending_check"], [null, "not_public"]]);
  assert.deepEqual([rows[0].video?.viewCount, rows[0].video?.likeCount, rows[0].video?.commentCount, rows[0].video?.durationSeconds], [0, null, 3, 667]);
  assert.deepEqual([rows[3].video?.viewCount, rows[3].video?.publishedAt], [null, null]);
  const isRead = (call: string) => call.startsWith("GET ");
  const isTokenRefresh = (call: string) => call === "POST /token";
  assert.ok(state.calls.every((call) => isRead(call) || isTokenRefresh(call)));
  const stored = await readFile(path.join(dir, "app", "youtube-snapshots", `${result.snapshot!.id}.json`), "utf8");
  assert.doesNotMatch(stored, /secret-value|refresh-value|access/);
});

test("a failure keeps the previous record and reports a fixed message", async () => {
  const state = { calls: [] as string[], fail: false };
  const store = new YoutubeMetricsStore(path.join(dir, "app"), api(state));
  await store.connect(token);
  const before = await store.refresh();
  state.fail = true;
  await assert.rejects(store.refresh(), (e: Error) => e.message.startsWith("YOUTUBE_PERMISSION") && !e.message.includes("secret-value"));
  const after = await store.get();
  assert.equal(after.snapshot?.id, before.snapshot?.id);
  state.fail = false;
  const second = await store.refresh();
  assert.deepEqual(second.history.map((h) => h.id), [second.snapshot?.id, before.snapshot?.id]);
  assert.equal((await store.get({ snapshotId: before.snapshot!.id })).snapshot?.id, before.snapshot?.id);
  assert.match(after.lastError ?? "", /YOUTUBE_PERMISSION/);
});

test("refuses a credential file others can read", async () => {
  await chmod(token, 0o644);
  const store = new YoutubeMetricsStore(path.join(dir, "app"), api({ calls: [] }));
  await assert.rejects(store.connect(token), /YOUTUBE_TOKEN/);
});

test("duration parsing treats unknown and zero as missing", () => {
  assert.equal(youtubeDuration("PT1H2M3S"), 3723);
  assert.equal(youtubeDuration("P0D"), null);
  assert.equal(youtubeDuration(undefined), null);
});
