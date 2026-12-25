import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { z } from "zod";
import {
  youtubeDuration,
  youtubeGetInput,
  youtubeSnapshotSchema,
  youtubeVideoId,
  youtubeWatchInput,
  type YoutubeMetricsState,
  type YoutubeVideo,
} from "../../domain/insights/youtube-metrics";
import { readJsonFile, writeJsonAtomic } from "../../shared/node/fs";
import { isPrivateFile } from "../../shared/node/private-file";

const settingsSchema = z.strictObject({
  tokenFile: z.string(),
  channelId: z.string(),
  channelTitle: z.string(),
});
const historySchema = z.array(
  z.strictObject({ id: z.string().uuid(), channelId: z.string(), collectedAt: z.string().datetime() }),
);
// Google's "authorized user" credential file. Only these fields are read; the file is never rewritten.
const credentialSchema = z.object({
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
  refresh_token: z.string().min(1),
});
const API = "https://www.googleapis.com/youtube/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
type Fetch = (url: URL, init: RequestInit) => Promise<Response>;
type Item = Record<string, any>;

/**
 * Reads the connected channel's uploads with GET requests only. Errors are fixed summaries so
 * credentials and server messages never leave this class.
 */
export class YoutubeMetricsStore {
  private running = false;
  private lastError: string | null = null;

  constructor(
    private root: string,
    private fetchImpl: Fetch = fetch,
    private changed: () => void = () => {},
  ) {}

  get busy() {
    return this.running;
  }

  private file(name: string) {
    return path.join(this.root, name);
  }
  private settings() {
    return readJsonFile(this.file("youtube-connection.json"), (v) => settingsSchema.parse(v), () => null);
  }
  private watch() {
    return readJsonFile(this.file("youtube-watch.json"), (v) => youtubeWatchInput.parse(v), () => []);
  }
  private history() {
    return readJsonFile(this.file("youtube-history.json"), (v) => historySchema.parse(v), () => []);
  }
  private async snapshot(id: string) {
    return youtubeSnapshotSchema.parse(JSON.parse(await readFile(this.file(path.join("youtube-snapshots", `${id}.json`)), "utf8")));
  }

  private async credential(file: string) {
    try {
      const info = await stat(file);
      if (!isPrivateFile(info, 65_536)) throw new Error();
      return credentialSchema.parse(JSON.parse(await readFile(file, "utf8")));
    } catch {
      throw new Error("YOUTUBE_TOKEN: 조회용 인증 파일(authorized user JSON)과 파일 권한(600)을 확인해주세요.");
    }
  }

  private async request(url: URL, init: RequestInit): Promise<Item> {
    const response = await this.fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => {
      throw new Error("YOUTUBE_NETWORK: 네트워크 연결 또는 요청 시간 초과로 가져오지 못했어요.");
    });
    if (!response.ok)
      throw new Error(
        response.status === 401 || (url.href === TOKEN_URL && response.status === 400)
          ? "YOUTUBE_AUTH_EXPIRED: 인증이 만료되거나 취소됐어요. 다시 인증한 뒤 가져와 주세요. 자동 재시도하지 않아요."
          : response.status === 403
            ? "YOUTUBE_PERMISSION: 조회 권한 또는 API 할당량을 확인해주세요."
            : `YOUTUBE_API: YouTube API가 정상 결과를 주지 않았어요 (HTTP ${response.status}).`,
      );
    return (await response.json()) as Item;
  }

  private async client(tokenFile: string) {
    const credential = await this.credential(tokenFile);
    const token = await this.request(new URL(TOKEN_URL), {
      method: "POST",
      body: new URLSearchParams({ ...credential, grant_type: "refresh_token" }),
    });
    const authorization = `Bearer ${String(token.access_token)}`;
    return async (resource: string, query: Record<string, string>) => {
      const url = new URL(`${API}/${resource}`);
      url.search = new URLSearchParams(query).toString();
      return this.request(url, { method: "GET", headers: { authorization } });
    };
  }

  private async channel(get: Awaited<ReturnType<YoutubeMetricsStore["client"]>>) {
    const item = (await get("channels", { part: "snippet,contentDetails", mine: "true" })).items?.[0];
    if (!item) throw new Error("YOUTUBE_CHANNEL: 이 인증으로 조회되는 채널이 없어요.");
    return {
      id: String(item.id),
      title: String(item.snippet?.title ?? ""),
      uploads: String(item.contentDetails?.relatedPlaylists?.uploads ?? ""),
    };
  }

  private async exclusive(work: () => Promise<void>) {
    if (this.running) throw new Error("YOUTUBE_BUSY: 현재 가져오기가 끝난 뒤 다시 시도해주세요.");
    this.running = true;
    this.lastError = null;
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      await work();
    } catch (error) {
      this.lastError = error instanceof Error && error.message.startsWith("YOUTUBE_")
        ? error.message
        : "YOUTUBE_COLLECTION_FAILED: 가져오기를 완료하지 못했어요. 이전 기록은 유지돼요.";
      throw new Error(this.lastError);
    } finally {
      this.running = false;
      this.changed();
    }
  }

  async get(input: unknown = {}): Promise<YoutubeMetricsState> {
    const { snapshotId } = youtubeGetInput.parse(input);
    const settings = await this.settings();
    const history = (await this.history()).filter((h) => h.channelId === settings?.channelId);
    const selected = snapshotId ? history.find((h) => h.id === snapshotId) : history[0];
    if (snapshotId && !selected) throw new Error("YOUTUBE_SNAPSHOT: 이 채널의 수집 기록을 찾지 못했어요.");
    return {
      connection: settings
        ? {
            channelTitle: settings.channelTitle,
            tokenReady: await this.credential(settings.tokenFile).then(() => true, () => false),
          }
        : null,
      watch: await this.watch(),
      snapshot: selected ? await this.snapshot(selected.id) : null,
      history: history.slice(0, 50).map(({ id, collectedAt }) => ({ id, collectedAt })),
      busy: this.running,
      lastError: this.lastError,
    };
  }

  async connect(tokenFile: string) {
    if (!path.isAbsolute(tokenFile)) throw new Error("YOUTUBE_TOKEN: 인증 파일을 다시 선택해주세요.");
    await this.exclusive(async () => {
      const channel = await this.channel(await this.client(tokenFile));
      await writeJsonAtomic(
        this.file("youtube-connection.json"),
        { tokenFile, channelId: channel.id, channelTitle: channel.title },
        { mode: 0o600 },
      );
    });
    return this.get();
  }

  async setWatch(raw: unknown) {
    const watch = youtubeWatchInput.parse(raw);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeJsonAtomic(this.file("youtube-watch.json"), watch, { mode: 0o600 });
    this.changed();
    return this.get();
  }

  /** The newest 50 uploads plus every watched video ID. The previous record survives a failure. */
  async refresh() {
    await this.exclusive(async () => {
      const settings = await this.settings();
      if (!settings) throw new Error("YOUTUBE_NOT_CONNECTED: 먼저 조회용 인증 파일을 연결해주세요.");
      const collectedAt = new Date().toISOString();
      const get = await this.client(settings.tokenFile);
      const channel = await this.channel(get);
      if (channel.id !== settings.channelId)
        throw new Error("YOUTUBE_CHANNEL: 연결한 채널과 다른 채널의 인증이에요. 다시 연결해주세요.");
      const uploads = await get("playlistItems", { part: "contentDetails", playlistId: channel.uploads, maxResults: "50" });
      const ids = [...new Set([
        ...(await this.watch()).map((w) => w.videoId),
        ...(uploads.items ?? []).map((i: Item) => i.contentDetails?.videoId),
      ])].filter((id): id is string => youtubeVideoId.safeParse(id).success).slice(0, 100);
      const videos: YoutubeVideo[] = [];
      for (let i = 0; i < ids.length; i += 50) {
        const page = await get("videos", { part: "snippet,contentDetails,statistics,status", id: ids.slice(i, i + 50).join(",") });
        // Only the connected channel's own videos are kept.
        videos.push(...(page.items ?? []).filter((v: Item) => v.snippet?.channelId === channel.id).map(video));
      }
      videos.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
      const id = randomUUID();
      await mkdir(this.file("youtube-snapshots"), { recursive: true, mode: 0o700 });
      await writeJsonAtomic(
        this.file(path.join("youtube-snapshots", `${id}.json`)),
        youtubeSnapshotSchema.parse({
          schemaVersion: 1,
          id,
          collectedAt,
          channelId: channel.id,
          channelTitle: channel.title,
          videos,
        }),
        { mode: 0o600 },
      );
      await writeJsonAtomic(
        this.file("youtube-history.json"),
        [{ id, channelId: channel.id, collectedAt }, ...(await this.history())],
        { mode: 0o600 },
      );
    });
    return this.get();
  }
}

function video(item: Item): YoutubeVideo {
  const privacyStatus = item.status?.privacyStatus;
  const open = privacyStatus === "public";
  const number = (value: unknown) => (open && typeof value === "string" && /^\d+$/.test(value) ? Number(value) : null);
  return {
    videoId: item.id,
    title: String(item.snippet?.title ?? ""),
    privacyStatus: open || privacyStatus === "unlisted" ? privacyStatus : "private",
    publishedAt: open && item.snippet?.publishedAt ? new Date(item.snippet.publishedAt).toISOString() : null,
    durationSeconds: youtubeDuration(item.contentDetails?.duration),
    viewCount: number(item.statistics?.viewCount),
    likeCount: number(item.statistics?.likeCount),
    commentCount: number(item.statistics?.commentCount),
  };
}
