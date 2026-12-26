import {
  sameOrigin,
  owner,
  service,
  type InstructionEnv,
} from "./instructions.mjs";

// One object pair per waiting recall run: recall/v2/<runId>/{state,draft}.json.
const prefix = "recall/v2/";
const stateKey = (id: string) => prefix + id + "/state.json";
const draftKey = (id: string) => prefix + id + "/draft.json";
const imageKey = (id: string, hash: string) => prefix + id + "/img/" + hash;
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const route = /^\/api\/(?:bridge\/)?recall(?:\/([a-f0-9-]{36})(\/draft|\/image\/[a-f0-9]{64})?)?$/;
const headers = {
  "Cache-Control": "private, no-store",
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
};
const reply = (data: unknown, status = 200) =>
  Response.json(data, { status, headers });
export type NoteState = {
  task: string;
  title: string;
  projectId: string;
  revision: string;
  noteLength: number;
  text: string;
  ack?: string;
  pending?: { id: string; text: string };
  closed?: boolean;
  conflict?: boolean;
};
/** What the phone lists before it opens one draft. No note text. */
export type NoteSummary = {
  id: string;
  task: string;
  title: string;
  projectId: string;
  noteChars: number;
  pending: boolean;
  closed: boolean;
};
async function summaries(bucket: R2Bucket): Promise<NoteSummary[]> {
  const items: NoteSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor });
    for (const object of page.objects) {
      const id = /^recall\/v2\/([a-f0-9-]{36})\/state\.json$/.exec(object.key)?.[1];
      const found = id ? await bucket.get(object.key) : null;
      if (!id || !found) continue;
      const state = await found.json<NoteState>();
      items.push({
        id,
        task: state.task,
        title: state.title ?? "",
        projectId: state.projectId ?? "",
        noteChars: (state.text ?? "").length,
        pending: !!state.pending,
        closed: !!state.closed,
      });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return items.sort((a, b) => a.title.localeCompare(b.title, "ko"));
}
async function clearImages(bucket: R2Bucket, id: string, stale: (hash: string) => boolean) {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: prefix + id + "/img/", cursor });
    const keys = page.objects.map((object) => object.key).filter((key) => stale(key.slice(key.lastIndexOf("/") + 1)));
    if (keys.length) await bucket.delete(keys);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}
async function clear(bucket: R2Bucket, id: string, withState: boolean) {
  await bucket.delete(withState ? [stateKey(id), draftKey(id)] : [draftKey(id)]);
  await clearImages(bucket, id, () => true);
}
/** Draft photos live beside the draft, one object each, so the phone loads them as it scrolls. */
async function image(req: Request, bucket: R2Bucket, mac: boolean, key: string) {
  if (req.method === "GET" || req.method === "HEAD") {
    const found = req.method === "GET" ? await bucket.get(key) : await bucket.head(key);
    if (!found) return reply({}, 404);
    return new Response("body" in found ? (found as R2ObjectBody).body : null, {
      headers: {
        "Content-Type": found.httpMetadata?.contentType ?? "application/octet-stream",
        "Content-Length": String(found.size),
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (!mac || req.method !== "PUT") return reply({}, 405);
  const type = req.headers.get("Content-Type") ?? "";
  if (!imageTypes.includes(type)) return reply({}, 415);
  const bytes = await req.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > 8000000) return reply({}, 413);
  await bucket.put(key, bytes, { httpMetadata: { contentType: type } });
  return reply({});
}
export const isRecallPath = (path: string) => route.test(path);
export async function recall(
  req: Request,
  env: InstructionEnv & { BUCKET?: R2Bucket },
) {
  const path = new URL(req.url).pathname;
  const mac = path.startsWith("/api/bridge/");
  if (mac ? !service(req, env) : !owner(req, env).ok && !service(req, env))
    return reply({}, 401);
  const bucket = env.BUCKET;
  if (!bucket) return reply({}, 503);
  const [, id, tail] = route.exec(path) ?? [];
  if (!id) {
    if (req.method !== "GET") return reply({}, 405);
    const items = await summaries(bucket);
    return reply({ items: mac ? items : items.filter((item) => !item.closed) });
  }
  if (tail?.startsWith("/image/")) return image(req, bucket, mac, imageKey(id, tail.slice(7)));
  const draft = !!tail;
  const object = draft ? draftKey(id) : stateKey(id);
  if (req.method === "GET") {
    const found = await bucket.get(object);
    if (!found) return reply(null);
    return new Response(found.body, {
      headers: { ...headers, ETag: found.httpEtag },
    });
  }
  if (mac && req.method === "DELETE" && !draft) {
    // The Mac drops a run that left the recall step; a note it has not taken yet stays.
    const found = await bucket.get(object);
    if (found && (await found.json<NoteState>()).pending) return reply({}, 409);
    await clear(bucket, id, true);
    return reply({});
  }
  const size = Number(req.headers.get("Content-Length"));
  if (size > (draft ? 12000000 : 1600000)) return reply({}, 413);
  if (mac && req.method === "PUT") {
    const match = req.headers.get("If-Match");
    if (!draft && !match) return reply({}, 428);
    const data = await req.text();
    if (new TextEncoder().encode(data).length > (draft ? 12000000 : 1600000))
      return reply({}, 413);
    const saved = await bucket.put(
      object,
      data,
      draft
        ? {}
        : {
            onlyIf:
              match === "new"
                ? { etagDoesNotMatch: "*" }
                : { etagMatches: match!.replaceAll('"', "") },
          },
    );
    if (saved && !draft && JSON.parse(data).closed) await clear(bucket, id, false);
    // A new draft keeps only the photos it shows.
    if (saved && draft) {
      const used = new Set<string>(data.match(/[a-f0-9]{64}/g) ?? []);
      await clearImages(bucket, id, (hash) => !used.has(hash));
    }
    return reply({}, saved ? 200 : 409);
  }
  if (mac || draft || req.method !== "POST") return reply({}, 405);
  if (!owner(req, env).ok || !sameOrigin(req)) return reply({}, 403);
  if (
    size > 32000 ||
    !req.headers.get("Content-Type")?.startsWith("application/json")
  )
    return reply({}, 400);
  const input = await req
    .json<{ task: string; revision: string; id: string; text: string }>()
    .catch(() => null);
  if (
    !input ||
    typeof input.text !== "string" ||
    !input.text.trim() ||
    input.text.length > 6000 ||
    typeof input.id !== "string" ||
    !/^[-a-f0-9]{36}$/.test(input.id)
  )
    return reply({}, 400);
  const current = await bucket.get(object);
  if (!current) return reply({}, 409);
  const state = await current.json<NoteState>();
  if (state.closed || state.task !== input.task) return reply({}, 409);
  if (state.ack === input.id || state.pending?.id === input.id)
    return reply({ ok: true });
  if (state.pending || state.revision !== input.revision) return reply({}, 409);
  if (
    state.noteLength + 2 + new TextEncoder().encode(input.text).length >
    200000
  )
    return reply({}, 413);
  state.pending = { id: input.id, text: input.text };
  const saved = await bucket.put(object, JSON.stringify(state), {
    onlyIf: { etagMatches: current.etag },
  });
  return reply({ ok: !!saved }, saved ? 202 : 409);
}
