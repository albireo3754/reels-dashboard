import { draftLimits, draftRevisionFromDigests, draftRevisionFromEtag, draftEtag, draftFields,
  looksLikeMp4, sniffDraftCover, sha256Hex, type DraftField } from '@briefing/model';
import { rangeFor } from './contracts';

const { videoBytes: videoLimit, coverBytes: coverLimit, copyBytes: copyLimit } = draftLimits;
const requestLimit = videoLimit + coverLimit + copyLimit + 16 * 1024;
const privateHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });
const fail = (error: string, status: number) => reply({ error }, status);
const draftPath = /^\/api\/(bridge\/)?drafts\/([^/]+)(?:\/(video|cover))?$/;

export function isDraftRequest(req: Request) {
  return draftPath.test(new URL(req.url).pathname);
}

async function digestFile(file: File) {
  // Hash the bounded upload without another full-size ArrayBuffer.
  const hash = new (crypto as Crypto & {DigestStream: typeof DigestStream}).DigestStream('SHA-256');
  await file.stream().pipeTo(hash);
  return Array.from(new Uint8Array(await hash.digest), n => n.toString(16).padStart(2, '0')).join('');
}

const tooLarge = (field: DraftField) => reply({error: 'TOO_LARGE', field}, 413);
const unsupported = (field: DraftField) => reply({error: 'UNSUPPORTED_MEDIA', field}, 415);

async function writeDraft(req: Request, bucket: R2Bucket, key: string, contentId: string) {
  const match = req.headers.get('If-Match'), none = req.headers.get('If-None-Match');
  const expected = draftRevisionFromEtag(match);
  const creating = none === '*' && match === null;
  if (!creating && (!expected || none !== null)) return fail('PRECONDITION_REQUIRED', 428);

  const length = req.headers.get('Content-Length');
  if (length && Number(length) > requestLimit) return tooLarge('video');
  if (!req.body || !req.headers.get('Content-Type')?.startsWith('multipart/form-data;')) return fail('INVALID_DRAFT', 400);
  let received = 0;
  const bounded = req.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > requestLimit) throw new Error('DRAFT_TOO_LARGE');
      controller.enqueue(chunk);
    },
  }));
  let form: FormData;
  try { form = await new Response(bounded, {headers: req.headers}).formData(); }
  catch { return received > requestLimit ? tooLarge('video') : fail('INVALID_DRAFT', 400); }
  if (Array.from(form.keys()).some(k => !Object.hasOwn(draftFields, k) || form.getAll(k).length !== 1))
    return fail('INVALID_DRAFT', 400);
  const video = form.get('video'), cover = form.get('cover'), copyField = form.get('copy') ?? '';
  if (!(video instanceof File) || !video.size || (cover !== null && (!(cover instanceof File) || !cover.size)))
    return fail('INVALID_DRAFT', 400);
  if (copyField instanceof File && copyField.size > copyLimit) return tooLarge('copy');
  const copyBytes = typeof copyField === 'string' ? new TextEncoder().encode(copyField) : new Uint8Array(await copyField.arrayBuffer());
  try { new TextDecoder('utf-8', {fatal: true}).decode(copyBytes); } catch { return fail('INVALID_DRAFT', 400); }
  if (video.size > videoLimit) return tooLarge('video');
  if ((cover?.size ?? 0) > coverLimit) return tooLarge('cover');
  if (copyBytes.length > copyLimit) return tooLarge('copy');
  if (video.type !== 'video/mp4' || !looksLikeMp4(new Uint8Array(await video.slice(0, 12).arrayBuffer()))) return unsupported('video');
  const imageMime = cover ? sniffDraftCover(new Uint8Array(await cover.slice(0, 12).arrayBuffer())) : '';
  if (imageMime === null || (cover && imageMime !== cover.type)) return unsupported('cover');
  const revision = await draftRevisionFromDigests({
    video: await digestFile(video), cover: cover && await digestFile(cover),
    copy: copyBytes.length ? await sha256Hex(copyBytes) : null,
  });
  const active = await bucket.head(key);
  const current = active?.customMetadata?.revision ?? null;
  const unchanged = () => reply({contentId, revision, unchanged: true});
  const conflict = (value: string | null) => reply({error: 'REVISION_MISMATCH', revision: value}, 412);
  if (current === revision) return unchanged();
  if (creating ? active !== null : expected !== current) return conflict(current);

  // The ETag protects this head/put pair; clients compare the cross-platform SHA revision.
  // The layout trailer keeps different divisions of the same bytes distinct in R2.
  const meta = { video: String(video.size), cover: String(cover?.size ?? 0), copy: String(copyBytes.length), imageMime, revision };
  const blob = new Blob([video, ...(cover ? [cover] : []), copyBytes, JSON.stringify(meta)]);
  const onlyIf = new Headers(active ? { 'If-Match': active.httpEtag } : { 'If-None-Match': '*' });
  const saved = await bucket.put(key, blob, { onlyIf, customMetadata: meta });
  if (saved) return reply({contentId, revision, unchanged: false});
  const latest = (await bucket.head(key))?.customMetadata?.revision ?? null;
  return latest === revision ? unchanged() : conflict(latest);
}

async function readDraft(req: Request, bucket: R2Bucket, key: string, contentId: string, part?: string) {
  const saved = await bucket.head(key);
  if (!saved) return fail('NOT_FOUND', 404);
  const revision = saved.customMetadata!.revision;
  const expected = new URL(req.url).searchParams.get('v');
  if (expected && expected !== revision) return fail('SOURCE_CHANGED', 409);
  const meta = saved.customMetadata!;
  const video = Number(meta.video), cover = Number(meta.cover);
  const offset = part === 'video' ? 0 : part === 'cover' ? video : video + cover;
  const bytes = part === 'video' ? video : part === 'cover' ? cover : Number(meta.copy);
  const read = (start: number, length: number) => bucket.get(key, {
    onlyIf: { etagMatches: saved.etag }, range: { offset: offset + start, length },
  });
  if (!part) {
    let copy = '';
    if (bytes) {
      const object = await read(0, bytes);
      if (!object || !('body' in object)) return fail('SOURCE_CHANGED', 409);
      copy = new TextDecoder('utf-8', {ignoreBOM: true}).decode(await object.arrayBuffer());
    }
    return reply({ contentId, revision, hasCover: cover > 0, copy: copy || null, video: {bytes: video}, updatedAt: saved.uploaded.toISOString() });
  }
  if (!bytes) return fail('NOT_FOUND', 404);
  const headers = new Headers({ ...privateHeaders, 'Accept-Ranges': 'bytes', ETag: draftEtag(revision),
    'Content-Type': part === 'video' ? 'video/mp4' : meta.imageMime, 'Content-Disposition': 'inline' });
  const ifRange = req.headers.get('If-Range');
  let range;
  try { range = rangeFor(!ifRange || ifRange === draftEtag(revision) ? req.headers.get('Range') : null, bytes, bytes); }
  catch { headers.set('Content-Range', 'bytes */' + bytes); return new Response(null, { status: 416, headers }); }
  const count = range.end - range.start + 1;
  headers.set('Content-Length', String(count));
  if (range.partial) headers.set('Content-Range', `bytes ${range.start}-${range.end}/${bytes}`);
  const init = { status: range.partial ? 206 : 200, headers };
  if (req.method === 'HEAD') return new Response(null, init);
  const object = await read(range.start, count);
  return object && 'body' in object ? new Response(object.body, init) : fail('SOURCE_CHANGED', 409);
}

// Called behind the existing bridge write or authenticated Site read gate.
export async function handleDraft(req: Request, db: D1Database, bucket?: R2Bucket) {
  const path = draftPath.exec(new URL(req.url).pathname)!;
  const [, bridge, encoded, part] = path;
  if (bridge ? req.method !== 'PUT' || part : !(req.method === 'GET' || (part && req.method === 'HEAD')))
    return fail('METHOD_NOT_ALLOWED', 405);
  let id;
  try { id = decodeURIComponent(encoded); } catch { return fail('INVALID_CONTENT', 400); }
  if (id.startsWith('capture:') || !await db.prepare(
    "SELECT 1 FROM contents WHERE id=? AND run_id=(SELECT latest_run_id FROM sources WHERE id='primary-mac')",
  ).bind(id).first()) return fail('UNKNOWN_CONTENT', 404);
  if (!bucket) return fail('RELAY_UNAVAILABLE', 503);
  const key = 'card-drafts/' + encodeURIComponent(id);
  return bridge ? writeDraft(req, bucket, key, id) : readDraft(req, bucket, key, id, part);
}
