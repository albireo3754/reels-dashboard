import { owner, service, type InstructionEnv } from "./instructions.mjs";

export async function blogReader(
  req: Request,
  env: InstructionEnv & { BUCKET?: R2Bucket },
) {
  const url = new URL(req.url);
  const bridge = url.pathname.startsWith("/api/bridge/");
  const fail = (status: number) => new Response(null, { status });
  if (bridge ? !service(req, env) : !owner(req, env).ok) return fail(401);
  const bucket = env.BUCKET;
  if (!bucket) return fail(503);
  const name = url.searchParams.get("key") ?? "index";
  if (!/^(index|[a-f0-9]{64})$/.test(name)) return fail(400);
  const key = "blog-reader/v1/" + name + ".json";
  const headers = {
    "Cache-Control": "private, no-store",
    "Content-Type": "application/json",
    "X-Content-Type-Options": "nosniff",
  };
  if (req.method === "GET") {
    const item = await bucket.get(key);
    if (!item) return fail(404);
    return new Response(item.body, {
      headers: { ...headers, ETag: item.httpEtag },
    });
  }
  if (!bridge || req.method !== "PUT") return fail(405);
  const size = Number(req.headers.get("content-length"));
  if (size > (name === "index" ? 1024 : 12288) * 1024)
    return fail(413);
  const bytes = await req.arrayBuffer();
  if (!bytes.byteLength || bytes.byteLength > (name === "index" ? 1024 : 12288) * 1024) return fail(413);
  if (name !== "index") {
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (n) => n.toString(16).padStart(2, "0"),
    ).join("");
    if (name !== hash) return fail(400);
  }
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(name === "index" ? data.items : data.blocks))
      return fail(400);
  } catch {
    return fail(400);
  }
  const match = req.headers.get("if-match");
  if (name === "index" && !match) return fail(428);
  const result = await bucket.put(key, bytes, {
    onlyIf:
      name === "index"
        ? match === "new"
          ? { etagDoesNotMatch: "*" }
          : { etagMatches: match!.replaceAll('"', "") }
        : undefined,
  });
  return fail(result ? 204 : 412);
}
