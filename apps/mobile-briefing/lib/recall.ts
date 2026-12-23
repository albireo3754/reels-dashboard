import {
  sameOrigin,
  owner,
  service,
  type InstructionEnv,
} from "./instructions.mjs";

const key = "recall/v1/state.json";
const draftKey = "recall/v1/draft.json";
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
  const draft = path.endsWith("/draft");
  const object = draft ? draftKey : key;
  if (req.method === "GET") {
    const found = await bucket.get(object);
    if (!found) return reply(null);
    return new Response(found.body, {
      headers: { ...headers, ETag: found.httpEtag },
    });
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
    if (saved && !draft && JSON.parse(data).closed)
      await bucket.delete(draftKey);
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
  const current = await bucket.get(key);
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
  const saved = await bucket.put(key, JSON.stringify(state), {
    onlyIf: { etagMatches: current.etag },
  });
  return reply({ ok: !!saved }, saved ? 202 : 409);
}
