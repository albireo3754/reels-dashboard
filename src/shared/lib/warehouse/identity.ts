import { createHash } from "node:crypto";
import { fail, hashable } from "./types";
export const hash = (v: unknown) =>
  createHash("sha256")
    .update(typeof v === "string" ? v : hashable(v))
    .digest("hex");
export const outputId = (project: string, channel: string) =>
  hash([project, channel]);
export const contentKey = (platform: string, native: string) =>
  hash([platform, native]);
export const sessionId = (parts: unknown[]) => hash(parts);
export const channelOf = (source: string) =>
  ({
    instagram: "reels",
    "naver-clip": "clip",
    naver_clip: "clip",
    naver_blog: "blog",
  })[source] ?? source;
/** Document type of an owned publication. Only Instagram is a reel; an unlisted channel is not guessed. */
export const ownedEntityType = (channel: string) =>
  ({
    reels: "owned_reel",
    blog: "owned_blog",
    clip: "owned_clip",
    youtube: "owned_youtube",
  })[channel] ?? "owned_content";
export function referenceIdentity(raw: string, platform?: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return fail("INVALID_URL", "A public HTTP(S) content URL is required.");
  }
  if (!["https:", "http:"].includes(u.protocol) || u.username || u.password)
    fail("INVALID_URL", "A public HTTP(S) content URL is required.");
  for (const [key] of u.searchParams)
    if (
      /token|signature|credential|password|secret|authorization|api.?key|^sig$|^key$|^x-amz-|^x-goog-/i.test(
        key,
      )
    )
      fail("TOKEN_URL", "Credential or signed URLs are not accepted.");
  if (/token|signature|credential|secret|password/i.test(u.hash))
    fail("TOKEN_URL", "Credential URLs are not accepted.");
  u.hash = "";
  for (const [key] of [...u.searchParams])
    if (/^utm_|^igsh$|^igshid$|^fbclid$|^si$/i.test(key))
      u.searchParams.delete(key);
  u.searchParams.sort();
  let native: string | null = null;
  if (/(^|\.)instagram\.com$/.test(u.hostname)) {
    platform ??= "instagram";
    const m = u.pathname.match(/\/(?:reels?|p|tv)\/([A-Za-z0-9_-]+)(?:\/|$)/);
    if (m) {
      native = m[1];
      u = new URL(
        `https://www.instagram.com/${/\/reels?\//.test(u.pathname) ? "reel" : "p"}/${native}/`,
      );
    }
  } else if (/^(?:m\.)?blog\.naver\.com$/.test(u.hostname)) {
    platform ??= "naver_blog";
    const m = u.pathname.match(/^\/([^/]+)\/(\d+)\/?$/);
    const blog = m?.[1] ?? u.searchParams.get("blogId");
    const log = m?.[2] ?? u.searchParams.get("logNo");
    if (blog && log && /^\d+$/.test(log)) {
      native = `${blog}:${log}`;
      u = new URL(`https://blog.naver.com/${blog}/${log}`);
    }
  }
  platform ??= "unknown";
  const url = u.toString();
  return {
    refId: hash([platform, native ?? url]),
    platform,
    nativeId: native,
    url,
  };
}
