/**
 * Blog neighbor outreach records, ported from pipelines/blog-outreach/outreach.py with the same rules.
 * Stores only: nothing here contacts Naver or KakaoTalk. Runtime-neutral: it reaches SQLite only
 * through the Db interface, and otherwise uses node:fs and node:crypto.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Db, type Param, type Row, isoSeconds, now, transaction } from "./db";
import { dumps, pyStr } from "./pyjson";

export const neighborStatuses = ["unknown", "none", "requested", "mutual"] as const;
export const actionResults = ["success", "partial", "failed", "skipped", "unknown"] as const;

export const postInText = /https?:\/\/(?:m\.)?blog\.naver\.com\/[A-Za-z0-9_\-./?=&%]+/g;
const shortLink = /https?:\/\/naver\.me\/[A-Za-z0-9_-]+/g;
const blogIdPattern = /^[A-Za-z0-9_-]{1,64}$/;

/** A request the records refuse. Printed as "Rejected: …" like Python. */
export class Rejected extends Error {
  override name = "Rejected";
}
/** The Python exception a failure stands for (KeyError, TypeError, ValueError…), so messages read the same. */
export class PyError extends Error {
  constructor(override name: string, message: string) {
    super(message);
  }
}

type Item = Record<string, unknown>;
type Post = [url: string, blogId: string, logNo: string];

/** Python truthiness of a JSON value. */
const truthy = (value: unknown) =>
  !(value === undefined || value === null || value === false || value === 0 || value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0));

/** Python's str.strip(): its whitespace set differs from JavaScript's trim(). */
export const pyStrip = (value: string) => value.replace(/^[\t\n\v\f\r\x1c-\x1f \x85\xa0\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}]+|[\t\n\v\f\r\x1c-\x1f \x85\xa0\u{1680}\u{2000}-\u{200a}\u{2028}\u{2029}\u{202f}\u{205f}\u{3000}]+$/gu, "");

const pyRepr = (value: string) => (value.includes("'") && !value.includes('"') ? JSON.stringify(value) : "'" + value.replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'");

const typeName = (value: unknown) =>
  value === null ? "NoneType" : typeof value === "number" ? (Number.isInteger(value) ? "int" : "float") : typeof value === "boolean" ? "bool" : "object";

/** item[name] with Python's errors: KeyError for a missing key, TypeError for a non-object. */
export function key(item: unknown, name: string): unknown {
  if (typeof item === "string") throw new PyError("TypeError", "string indices must be integers, not 'str'");
  if (Array.isArray(item)) throw new PyError("TypeError", "list indices must be integers or slices, not str");
  if (item === null || typeof item !== "object") throw new PyError("TypeError", `'${typeName(item)}' object is not subscriptable`);
  if (!Object.hasOwn(item, name)) throw new PyError("KeyError", pyRepr(name));
  return (item as Item)[name];
}
/** item.get(name): null for a missing key. */
export const get = (item: Item, name: string): unknown => (Object.hasOwn(item, name) ? item[name] : null);

/** A value SQLite can bind, refusing what Python's sqlite3 refuses. */
function bindable(value: unknown): Param {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  throw new PyError("ProgrammingError", `type '${Array.isArray(value) ? "list" : "dict"}' is not supported`);
}

function decode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }
}
/** parse_qs(query)[name][0]: `&`-separated, `+` is a space, blank values dropped. */
function queryValue(query: string, name: string) {
  for (const pair of query.split("&")) {
    const at = pair.indexOf("=");
    if (at < 0) continue;
    const value = decode(pair.slice(at + 1).replace(/\+/g, " "));
    if (value && decode(pair.slice(0, at).replace(/\+/g, " ")) === name) return value;
  }
  return "";
}

/** The canonical mobile URL, blog id and post number, or null when it is not a Naver blog post. */
export function parsePost(value: string): Post | null {
  const trimmed = pyStrip(value).replace(/[.,)]+$/, "");
  const split = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/s.exec(trimmed);
  if (!split) return null;
  const [, scheme, netloc, pathname, query = ""] = split;
  if (!["http", "https"].includes(scheme.toLowerCase()) || !["blog.naver.com", "m.blog.naver.com"].includes(netloc)) return null;
  let blogId = queryValue(query, "blogId");
  let logNo = queryValue(query, "logNo");
  if (!(blogId && logNo)) {
    const match = /^\/([A-Za-z0-9_-]+)\/(\p{Nd}+)\/?$/u.exec(pathname);
    if (!match) return null;
    [, blogId, logNo] = match;
  }
  if (!blogIdPattern.test(blogId) || !/^\p{Nd}{1,20}$/u.test(logNo)) return null;
  // Same form as the app's blog-comments records.
  return [`https://m.blog.naver.com/${blogId}/${logNo}`, blogId, logNo];
}

export function requirePost(value: unknown): Post {
  if (typeof value !== "string") throw new Rejected("post_url must be a string");
  const post = parsePost(value);
  if (!post) throw new Rejected("not a Naver blog post URL");
  return post;
}

const isoPattern =
  /^([0-9]{4})-?([0-9]{2})-?([0-9]{2})(?:[\s\S]([0-9]{2})(?::?([0-9]{2})(?::?([0-9]{2})(?:[.,]([0-9]+))?)?)?(?:(Z|z)|([+-])([0-9]{2})(?::?([0-9]{2})(?::?([0-9]{2})(?:\.[0-9]+)?)?)?)?)?$/;

const leap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const monthDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * datetime.fromisoformat(value) as an instant: ms since the epoch (fractions kept to the millisecond) and
 * whether the text named a timezone. A naive time is read as UTC; callers decide what naive means.
 * Raises ValueError like Python for text fromisoformat refuses.
 */
export function parseIsoformat(value: string): { ms: number; aware: boolean } {
  const match = isoPattern.exec(value);
  const invalid = () => new PyError("ValueError", `Invalid isoformat string: ${pyRepr(value)}`);
  if (!match) throw invalid();
  const [, y, mo, d, h = "0", mi = "0", s = "0", fraction = "", zulu, sign, oh = "0", om = "0", os = "0"] = match;
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number);
  const days = month === 2 && leap(year) ? 29 : monthDays[month - 1];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days || hour > 23 || minute > 59 || second > 59 || Number(oh) > 23 || Number(om) > 59 || Number(os) > 59)
    throw invalid();
  const offset = sign ? (sign === "-" ? -1 : 1) * (Number(oh) * 3600 + Number(om) * 60 + Number(os)) : 0;
  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, Number((fraction + "000").slice(0, 3)));
  return { ms: local.getTime() - offset * 1000, aware: Boolean(zulu || sign) };
}

/** datetime.fromisoformat(value) converted to UTC "YYYY-MM-DDTHH:MM:SSZ"; a timezone is required. */
export function timestamp(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Rejected("timestamp must be an ISO 8601 string with a timezone");
  const { ms, aware } = parseIsoformat(value);
  if (!aware) throw new Rejected("timestamp must include a timezone");
  return isoSeconds(ms);
}

function addBlog(db: Db, blogId: string) {
  db.run("INSERT INTO blogs (blog_id, updated_at) VALUES (?, ?) ON CONFLICT (blog_id) DO NOTHING", blogId, now());
}

/** An observed status never lowers mutual, and only mutual replaces requested. */
export function setNeighbor(db: Db, blogId: unknown, status: unknown, observed = false) {
  if (typeof blogId !== "string" || !blogIdPattern.test(blogId)) throw new Rejected("invalid blog_id");
  if (!(neighborStatuses as readonly unknown[]).includes(status)) throw new Rejected("invalid neighbor_status");
  addBlog(db, blogId);
  if (observed) {
    const current = db.get<{ neighbor_status: string; request_sent_at: string | null }>("SELECT neighbor_status, request_sent_at FROM blogs WHERE blog_id = ?", blogId)!;
    if (current.neighbor_status === "mutual" || (current.neighbor_status === "requested" && status !== "mutual")) {
      if (current.neighbor_status === "requested" && status === "requested" && current.request_sent_at === null)
        db.run("UPDATE blogs SET request_sent_at = ? WHERE blog_id = ?", now(), blogId);
      return;
    }
  }
  const at = now();
  const current = db.get<{ neighbor_status: string; request_sent_at: string | null }>("SELECT neighbor_status, request_sent_at FROM blogs WHERE blog_id = ?", blogId)!;
  const requestSentAt = status === "requested"
    ? current.neighbor_status === "requested" ? current.request_sent_at ?? at : at
    : null;
  db.run("UPDATE blogs SET neighbor_status = ?, request_sent_at = ?, updated_at = ? WHERE blog_id = ?", status as string, requestSentAt, at, blogId);
}

const REQUEST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_BLACKLIST_REASON = "서이추 신청 후 7일 이상 수락 대기";

/** Permanently marks pending requests older than seven days without deleting their relationship history. */
export function blacklistExpiredRequests(db: Db, at = now()) {
  const instant = timestamp(at);
  if (!instant) throw new Rejected("timestamp must include a timezone");
  const cutoff = isoSeconds(Date.parse(instant) - REQUEST_MAX_AGE_MS);
  return transaction(db, () => {
    const expired = db.all<{ blog_id: string }>(
      "SELECT blog_id FROM blogs WHERE neighbor_status = 'requested' AND blacklisted_at IS NULL " +
        "AND request_sent_at IS NOT NULL AND request_sent_at <= ? ORDER BY request_sent_at, blog_id",
      cutoff,
    );
    for (const row of expired)
      db.run("UPDATE blogs SET blacklisted_at = ?, blacklist_reason = ? WHERE blog_id = ? AND blacklisted_at IS NULL",
        instant, REQUEST_BLACKLIST_REASON, row.blog_id);
    return expired.map((row) => row.blog_id);
  });
}

/** items: [{source_room, message_text, sender?, sent_at?, message_id?, collected_at?, post_url?, title?}] */
export function ingest(db: Db, items: Item[]) {
  const result = { messages_new: 0, posts_new: 0, without_post: 0, short_links: [] as string[] };
  transaction(db, () => {
    for (const item of items) {
      const room = key(item, "source_room");
      const text = key(item, "message_text");
      if (typeof room !== "string" || !pyStrip(room) || typeof text !== "string")
        throw new Rejected("source_room must be a nonempty string and message_text must be a string");
      const sender = get(item, "sender");
      const sentAt = timestamp(get(item, "sent_at"));
      const messageKey = get(item, "message_id");
      // The room scopes the id; without one, identical content is the same message.
      // The hash input is Python's json.dumps of the same list, so both runtimes find the same row.
      const raw = messageKey !== null ? [room, pyStr(messageKey)] : [room, sender, sentAt, text];
      const messageId = createHash("sha256").update(dumps(raw), "utf8").digest("hex");
      result.messages_new += db.run(
        "INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (message_id) DO NOTHING",
        messageId, room, bindable(sender), text, sentAt, timestamp(get(item, "collected_at")) || now(),
      );
      const explicit = get(item, "post_url");
      const posts = truthy(explicit)
        ? [requirePost(explicit)]
        : [...text.matchAll(postInText)].map(([url]) => parsePost(url)).filter((post): post is Post => post !== null);
      if (!posts.length) result.without_post += 1;
      if (!truthy(explicit)) result.short_links.push(...[...text.matchAll(shortLink)].map(([url]) => url));
      const title = get(item, "title");
      for (const [url, blogId, logNo] of posts) {
        addBlog(db, blogId);
        result.posts_new += db.run("INSERT INTO posts VALUES (?, ?, ?, ?, ?) ON CONFLICT (post_url) DO NOTHING", url, blogId, logNo, bindable(title), now());
        if (truthy(title)) db.run("UPDATE posts SET title = ? WHERE post_url = ?", bindable(title), url);
        db.run("INSERT INTO message_posts VALUES (?, ?) ON CONFLICT (message_id, post_url) DO NOTHING", messageId, url);
      }
    }
  });
  result.short_links = [...new Set(result.short_links)];
  return result;
}

/** items: [{post_url, food_score, reels_score, total_score, is_ad_spam?, status?, reason?, neighbor_status?}] */
export function score(db: Db, items: Item[]) {
  transaction(db, () => {
    for (const item of items) {
      const [url, blogId] = requirePost(key(item, "post_url"));
      if (!db.get("SELECT 1 FROM posts WHERE post_url = ?", url)) throw new Rejected(`unknown post, ingest it first: ${url}`);
      const spam = Object.hasOwn(item, "is_ad_spam") ? item.is_ad_spam : false;
      if (typeof spam !== "boolean") throw new Rejected("is_ad_spam must be a boolean");
      const scores = (["food_score", "reels_score", "total_score"] as const).map((name) => key(item, name));
      if (!scores.every((value) => typeof value === "number" && Number.isFinite(value))) throw new Rejected("scores must be finite numbers");
      const status = get(item, "status");
      db.run(
        "INSERT INTO scores VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (post_url) DO UPDATE SET " +
          "food_score = excluded.food_score, reels_score = excluded.reels_score, " +
          "total_score = excluded.total_score, is_ad_spam = excluded.is_ad_spam, " +
          "status = excluded.status, reason = excluded.reason, scored_at = excluded.scored_at",
        url, ...(scores as number[]), spam ? 1 : 0,
        truthy(status) ? bindable(status) : spam ? "filtered" : "eligible", bindable(get(item, "reason")), now(),
      );
      const neighborStatus = get(item, "neighbor_status");
      if (neighborStatus !== null) setNeighbor(db, blogId, neighborStatus, true);
    }
  });
  return { scored: items.length };
}

/** Path.read_text(encoding="utf-8"): invalid UTF-8 is an error and a BOM stays in the text. */
export function decodeUtf8(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new PyError("UnicodeDecodeError", "'utf-8' codec can't decode the input");
  }
}
export const readUtf8 = (file: string) => decodeUtf8(readFileSync(file));
/** Python's json.loads of a UTF-8 file: a BOM or invalid UTF-8 is an error, not skipped. */
export const readJsonFile = (file: string): unknown => parseJson(readUtf8(file));
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new PyError("JSONDecodeError", (error as Error).message);
  }
}

/** Blogs the app's blog-comments history already commented on. Read only; a missing file is none. */
export function commentedBlogs(file: string) {
  let data: unknown;
  try {
    data = readJsonFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set<string>();
    throw error;
  }
  // An unreadable history must stop the run rather than allow a second comment.
  const comments = key(data, "comments");
  if (!Array.isArray(comments)) throw new Rejected("blog comment history must contain an array");
  const done = new Set<string>();
  for (const comment of comments) {
    if (key(comment, "status") === "draft") continue;
    const blogId = key(comment, "blogId");
    if (blogId !== null && typeof blogId === "object") throw new PyError("TypeError", `unhashable type: '${Array.isArray(blogId) ? "list" : "dict"}'`);
    if (typeof blogId === "string") done.add(blogId);
  }
  return done;
}

export function candidates(db: Db, commentsFile: string, unscored = false, limit = 20) {
  blacklistExpiredRequests(db);
  const done = commentedBlogs(commentsFile);
  const where = unscored ? "s.post_url IS NULL" : "s.status = 'eligible' AND s.is_ad_spam = 0";
  const rows = db.all<Row & { blog_id: string }>(
    "SELECT p.post_url, p.blog_id, p.title, p.first_seen_at, b.neighbor_status, s.food_score, " +
      "s.reels_score, s.total_score, " +
      "(SELECT m.message_text FROM message_posts mp JOIN messages m ON m.message_id = mp.message_id " +
      " WHERE mp.post_url = p.post_url ORDER BY m.collected_at DESC LIMIT 1) AS message_text " +
      "FROM posts p JOIN blogs b ON b.blog_id = p.blog_id LEFT JOIN scores s ON s.post_url = p.post_url " +
      `WHERE ${where} AND p.blog_id NOT IN (SELECT blog_id FROM excluded_blogs) ` +
      "AND COALESCE(b.neighbor_status, 'unknown') NOT IN ('requested', 'mutual') " +
      "ORDER BY s.total_score DESC, p.first_seen_at DESC, p.post_url",
  );
  const out = rows.filter((row) => !done.has(row.blog_id));
  return { total: out.length, candidates: out.slice(0, Math.max(0, limit)) };
}

export function select(db: Db, commentsFile: string, postUrl: unknown) {
  blacklistExpiredRequests(db);
  const [url, blogId] = requirePost(postUrl);
  const done = commentedBlogs(commentsFile);
  return transaction(db, () => {
    const row = db.get<{ status: string; is_ad_spam: number }>("SELECT status, is_ad_spam FROM scores WHERE post_url = ?", url);
    if (!row || row.status !== "eligible" || row.is_ad_spam) throw new Rejected("post is not scored as eligible");
    const neighbor = db.get<{ neighbor_status: string }>("SELECT neighbor_status FROM blogs WHERE blog_id = ?", blogId);
    if (
      done.has(blogId) ||
      db.get("SELECT 1 FROM excluded_blogs WHERE blog_id = ?", blogId) ||
      (neighbor && ["requested", "mutual"].includes(neighbor.neighbor_status))
    )
      throw new Rejected(`blog is already handled: ${blogId}`);
    const actionId = randomUUID();
    db.run("INSERT INTO actions (action_id, post_url, blog_id, selected_at) VALUES (?, ?, ?, ?)", actionId, url, blogId, now());
    return { action_id: actionId, post_url: url, blog_id: blogId };
  });
}

/** Records how a selected action ended. failed/skipped release the blog; confirmed activity never downgrades. */
export function finish(
  db: Db,
  actionId: string,
  result: string,
  commentText: string | null = null,
  neighborStatus: string | null = null,
  note: string | null = null,
) {
  return transaction(db, () => {
    const row = db.get<{ blog_id: string; action_result: string; comment_text: string | null; neighbor_status: string | null }>(
      "SELECT blog_id, action_result, comment_text, neighbor_status FROM actions WHERE action_id = ?",
      actionId,
    );
    if (!row) throw new Rejected("unknown action_id");
    const previous = row.action_result;
    const released = ["failed", "skipped"];
    const external = ["requested", "mutual"];
    if (released.includes(previous) && (result !== previous || commentText !== null || neighborStatus !== null))
      throw new Rejected("a released action cannot change its outcome or record external activity");
    if ((previous === "success" && result !== "success") || (previous === "partial" && !["partial", "success"].includes(result)))
      throw new Rejected("an action with confirmed activity cannot downgrade its outcome");
    if (
      released.includes(result) &&
      (commentText !== null || row.comment_text !== null ||
        (neighborStatus !== null && external.includes(neighborStatus)) || (row.neighbor_status !== null && external.includes(row.neighbor_status)))
    )
      throw new Rejected("use partial when any external activity succeeded");
    db.run(
      "UPDATE actions SET action_result = ?, comment_text = COALESCE(?, comment_text), " +
        "neighbor_status = COALESCE(?, neighbor_status), note = COALESCE(?, note), " +
        "finished_at = CASE WHEN action_result = ? THEN finished_at ELSE ? END WHERE action_id = ?",
      result, commentText, neighborStatus, note, result, now(), actionId,
    );
    if (neighborStatus !== null) setNeighbor(db, row.blog_id, neighborStatus, true);
    return { action_id: actionId, action_result: result };
  });
}

/** `neighbor`: a confirmed correction, so it may lower a status. */
export function neighbor(db: Db, blogId: string, status: string) {
  transaction(db, () => setNeighbor(db, blogId, status));
  return { blog_id: blogId, neighbor_status: status };
}

export function schemaVersion(db: Db) {
  return db.get<{ version: number | null }>("SELECT MAX(version) AS version FROM schema_migrations")!.version;
}

/** export.py: the analytics views only (no sender, message or comment text), ordered by their first column. */
export const exportViews = { posts: "analytics_posts", actions: "analytics_actions", blacklist: "analytics_blacklist" } as const;
export function exportRows(db: Db, dataset: keyof typeof exportViews) {
  return db.all(`SELECT * FROM ${exportViews[dataset]} ORDER BY 1`);
}
