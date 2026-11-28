// Original-file relay: the phone asks for a registered byte range, this Worker queues it for the
// Mac bridge, and the bytes come back through R2. Nothing here knows a filesystem path.
import { rangeFor } from './contracts';
import { mediaErrors, isMediaErrorCode, type MediaErrorCode } from './media-errors.mjs';

const relayPrefix = 'relay/';
const chunkSize = 2 * 1024 * 1024;
// A queued range lives long enough for one bridge poll cycle; a stalled bridge is given up on.
const rangeLeaseMs = 30_000;
const rangeWaitMs = 16_000;
// A bridge that claimed a range and then died keeps its row this long, so its upload can still land.
const uploadGraceMs = 60_000;
const heartbeatMs = 45_000;
// Failures the bridge reports about the file itself (never about the relay).
const sourceErrors = ['SOURCE_CHANGED', 'SOURCE_UNAVAILABLE', 'NOT_LOCAL', 'READ_TIMEOUT'] as const;
const inlineTypes = /^(image\/(png|jpeg|webp|heic)|video\/(mp4|quicktime)|audio\/)/;
const cacheControl = 'private, no-store';

type SourceError = typeof sourceErrors[number];
export type MediaBindings = { db: D1Database; bucket: R2Bucket };
type MediaAsset = {
  object_key: string; etag: string; file_name: string; mime_type: string; bytes: number;
  is_directory: number; available: number; heartbeat_at: string;
};
type Range = { start: number; end: number; partial: boolean };
type RequestRow = { status: string; error: string | null };

const iso = (offset = 0) => new Date(Date.now() + offset).toISOString();
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': cacheControl } });
const failure = (code: MediaErrorCode, status = mediaErrors[code].status) =>
  json({ error: code, message: mediaErrors[code].message }, status);
const isSourceError = (code: string): code is SourceError => sourceErrors.some(value => value === code);
const isOnline = (asset: Pick<MediaAsset, 'heartbeat_at'>) => Date.now() - Date.parse(asset.heartbeat_at) < heartbeatMs;
const httpEtag = (etag: string) => etag.startsWith('"') ? etag : `"${etag}"`;
const errorCode = (error: unknown): MediaErrorCode =>
  error instanceof Error && isMediaErrorCode(error.message) ? error.message : 'RELAY_FAILED';

// Only the asset of the snapshot the source currently points at can be read: a stale run never is.
function findAsset(db: D1Database, id: string) {
  return db.prepare(`
    SELECT a.object_key, a.etag, a.file_name, a.mime_type, a.bytes, a.is_directory, a.available,
           s.heartbeat_at
    FROM sources s JOIN assets a ON a.run_id = s.latest_run_id
    WHERE s.id = 'primary-mac' AND a.id = ?
  `).bind(id).first<MediaAsset>();
}

function headersFor(asset: MediaAsset, range: Range) {
  const inline = inlineTypes.test(asset.mime_type);
  const headers = new Headers({
    'Content-Type': inline ? asset.mime_type : 'application/octet-stream',
    'Content-Length': String(range.end - range.start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    ETag: httpEtag(asset.etag),
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(asset.file_name)}`,
  });
  if (range.partial) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${asset.bytes}`);
  return headers;
}

function notSatisfiable(asset: MediaAsset) {
  return new Response(null, {
    status: 416,
    headers: {
      'Content-Range': `bytes */${asset.bytes}`, 'Accept-Ranges': 'bytes',
      'Cache-Control': cacheControl, ETag: httpEtag(asset.etag),
    },
  });
}

function pause(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, 350);
    signal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}

async function readBounded(request: Request, capacity: number) {
  if (Number(request.headers.get('content-length')) > capacity) return null;
  const reader = request.body?.getReader();
  const bytes = new Uint8Array(capacity);
  if (!reader) return bytes.subarray(0, 0);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (size + value.byteLength > capacity) {
        await reader.cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

// Give a queue row up. A failure row stays until it expires so the phone can ask what went wrong;
// a row the bridge already claimed is invalidated so the upload it is finishing is refused and
// deletes its own object.
async function release({ db, bucket }: MediaBindings, id: string) {
  const key = relayPrefix + id;
  const row = await db.prepare('SELECT status, error FROM media_requests WHERE id = ?')
    .bind(id).first<RequestRow>();
  if (!row) return;
  if (row.status === 'error') {
    await bucket.delete(key).catch(() => {});
    return;
  }
  if (row.status === 'uploading') {
    await db.prepare("UPDATE media_requests SET status = 'expired' WHERE id = ? AND status = 'uploading'")
      .bind(id).run();
  }
  await bucket.delete(key).catch(() => {});
  await db.prepare('DELETE FROM media_requests WHERE id = ?').bind(id).run();
}

async function fail(id: string, code: MediaErrorCode, db: D1Database) {
  await db.prepare("UPDATE media_requests SET status = 'error', error = ? WHERE id = ? AND status = 'pending'")
    .bind(code, id).run();
}

async function readRange(bindings: MediaBindings, asset: Pick<MediaAsset, 'object_key' | 'etag'>,
  start: number, end: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const { db, bucket } = bindings;
  const id = crypto.randomUUID();
  const key = relayPrefix + id;
  const deadline = Date.now() + rangeWaitMs;
  await db.prepare(`
    INSERT INTO media_requests (id, object_key, etag, range_start, range_end, status, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
  `).bind(id, asset.object_key, asset.etag, start, end, iso(), iso(rangeLeaseMs)).run();
  try {
    while (Date.now() < deadline) {
      await pause(signal);
      signal.throwIfAborted();
      const row = await db.prepare('SELECT status, error FROM media_requests WHERE id = ?')
        .bind(id).first<RequestRow>();
      if (!row) throw new Error('RELAY_TIMEOUT');
      if (row.status === 'error') throw new Error(isSourceError(row.error ?? '') ? row.error! : 'SOURCE_UNAVAILABLE');
      if (row.status === 'complete') {
        const object = await bucket.get(key);
        if (!object || object.size !== end - start + 1) throw new Error('RELAY_FAILED');
        return new Uint8Array(await object.arrayBuffer());
      }
    }
    throw new Error('RELAY_TIMEOUT');
  } catch (error) {
    const code = errorCode(error);
    signal.throwIfAborted();
    await fail(id, code, db).catch(() => {});
    throw new Error(code);
  } finally {
    await release(bindings, id).catch(() => {});
  }
}

export async function readMedia(request: Request, id: string, bindings: MediaBindings & { enabled: boolean }) {
  const { enabled, db, ...relay } = bindings;
  if (!enabled) return failure('MEDIA_NOT_ENABLED');
  const asset = await findAsset(db, id);
  if (!asset) return failure('NOT_FOUND');
  if (asset.is_directory) return failure('DIRECTORY');
  if (!asset.available) return failure('SOURCE_UNAVAILABLE');

  const etag = httpEtag(asset.etag);
  const ifRange = request.headers.get('if-range');
  // An explicit range is answered up to one relay chunk at a time; a plain request is the whole file.
  const header = ifRange && ifRange !== etag ? null : request.headers.get('range');
  let range: Range;
  try {
    range = rangeFor(header, asset.bytes, chunkSize);
  } catch {
    return notSatisfiable(asset);
  }
  if (!isOnline(asset)) return failure('LOCAL_OFFLINE');

  const headers = headersFor(asset, range);
  const status = range.partial ? 206 : 200;
  if (request.method === 'HEAD') return new Response(null, { headers, status });
  if (asset.bytes === 0) return new Response(null, { headers, status });

  const streamAbort = new AbortController();
  const signal = AbortSignal.any([request.signal, streamAbort.signal]);
  let position = range.start;
  const nextChunk = async (limit: number) => {
    const bytes = await readRange({ db, ...relay }, asset, position, Math.min(range.end, position + limit - 1), signal);
    position += bytes.byteLength;
    return bytes;
  };

  try {
    const first = await nextChunk(chunkSize);
    const fixed = new FixedLengthStream(range.end - range.start + 1);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(first);
        if (position > range.end) controller.close();
      },
      async pull(controller) {
        try {
          const bytes = await nextChunk(chunkSize);
          if (signal.aborted) return;
          controller.enqueue(bytes);
          if (position > range.end) controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
      cancel() {
        // Closing the viewer stops the range it was waiting on and never starts the next one.
        streamAbort.abort();
      },
    }, { highWaterMark: 0 });
    // Workers derive Content-Length from the body, so the relay hands over an exact-length stream.
    void stream.pipeTo(fixed.writable, { signal }).catch(() => {});
    return new Response(fixed.readable, { headers, status });
  } catch (error) {
    const code = errorCode(error);
    return failure(code, code === 'SOURCE_UNAVAILABLE' ? 503 : undefined);
  }
}

// A cheap answer for the phone before or after it mounts a media element: why the file cannot be
// opened, without starting a relay. The most recent failure the bridge reported is included, so a
// photo or video that failed to decode can still name its cause.
export async function mediaState(id: string, bindings: MediaBindings & { enabled: boolean }) {
  const { enabled, db } = bindings;
  if (!enabled) return failure('MEDIA_NOT_ENABLED');
  const asset = await findAsset(db, id);
  if (!asset) return failure('NOT_FOUND');
  if (asset.is_directory) return failure('DIRECTORY');
  if (!asset.available) return failure('SOURCE_UNAVAILABLE');
  if (!isOnline(asset)) return failure('LOCAL_OFFLINE');
  const last = await db.prepare(`
    SELECT error FROM media_requests
    WHERE object_key = ? AND etag = ? AND error IS NOT NULL AND expires_at > ?
    ORDER BY created_at DESC LIMIT 1
  `).bind(asset.object_key, asset.etag, iso()).first<{ error: string }>();
  if (last?.error && isMediaErrorCode(last.error)) {
    // A file the bridge could not read existed a moment ago, so the phone retries instead of "not found".
    return failure(last.error, last.error === 'SOURCE_UNAVAILABLE' ? 503 : undefined);
  }
  return json({ state: 'ready' });
}

// The bridge claims a range before uploading, so a reader that gave up can never be handed bytes
// it will not look at, and an object without a live claim is always reaped.
export async function acceptMediaJob(request: Request, id: string, { db, bucket }: MediaBindings) {
  const time = iso();
  const job = await db.prepare("SELECT * FROM media_requests WHERE id = ? AND status = 'pending' AND expires_at > ?")
    .bind(id, time).first<{ id: string; range_start: number; range_end: number }>();
  if (!job) return json({ error: 'EXPIRED' }, 409);

  const error = request.headers.get('x-reels-source-error');
  if (error !== null) {
    await db.prepare("UPDATE media_requests SET status = 'error', error = ? WHERE id = ?")
      .bind(isSourceError(error) ? error : 'SOURCE_UNAVAILABLE', job.id).run();
    return json({ ok: true });
  }

  const length = job.range_end - job.range_start + 1;
  const bytes = await readBounded(request, length);
  if (bytes?.byteLength !== length) return json({ error: 'INVALID_CHUNK' }, 400);

  const claim = await db.prepare("UPDATE media_requests SET status = 'uploading' WHERE id = ? AND status = 'pending'")
    .bind(job.id).run();
  if (!claim.meta.changes) return json({ error: 'EXPIRED' }, 409);
  const key = relayPrefix + job.id;
  try {
    await bucket.put(key, bytes);
  } catch {
    await db.prepare("UPDATE media_requests SET status = 'error', error = 'RELAY_FAILED' WHERE id = ?")
      .bind(job.id).run();
    return json({ error: 'RELAY_UNAVAILABLE' }, 503);
  }
  const complete = await db.prepare("UPDATE media_requests SET status = 'complete' WHERE id = ? AND status = 'uploading'")
    .bind(job.id).run();
  if (complete.meta.changes) return json({ ok: true });
  await bucket.delete(key).catch(() => {});
  await db.prepare('DELETE FROM media_requests WHERE id = ?').bind(job.id).run();
  return json({ error: 'EXPIRED' }, 409);
}

// Called from the authenticated heartbeat poll: rows past their lease lose their relay object too.
export async function reapExpiredMedia({ db, bucket }: MediaBindings) {
  const time = iso();
  const rows = await db.prepare(`
    SELECT id FROM media_requests WHERE expires_at <= ? AND (status <> 'uploading' OR expires_at <= ?)
    ORDER BY expires_at LIMIT 50
  `).bind(time, iso(-uploadGraceMs)).all<{ id: string }>();
  if (!rows.results.length) return;
  const ids = rows.results.map(row => row.id);
  await bucket.delete(ids.map(id => relayPrefix + id));
  await db.prepare(`DELETE FROM media_requests WHERE id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids).run();
}
