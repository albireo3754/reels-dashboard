import { draftPath, isDraftRevision, type DraftManifest } from "../../../packages/briefing/model";
import { errorMessage } from "../../shared/lib/errors";
import { credentialUnavailable, type Credential } from "./bridge-credential";
import { BriefingDraftFailed, siteFailure } from "./briefing-draft-error";

export type SiteReply = { status: number; body: any };

function siteOrigin(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw credentialUnavailable("The bridge credential has no valid site address.");
  }
  const loopback = parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !loopback) throw credentialUnavailable("The site address must be https.");
  return parsed.origin;
}

export function siteClient(credential: Credential, fetcher: typeof fetch, signal: AbortSignal) {
  const origin = siteOrigin(credential.url);
  const headers = { "OAI-Sites-Authorization": "Bearer " + credential.token, "X-Reels-Bridge-Key": credential.token };
  async function send(route: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const response = await fetcher(new URL(route, origin), {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    // The Sites front door answers a sign-in redirect when it does not accept the service token.
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw siteFailure("SITE_AUTH", "The site did not accept the bridge credential (it answered a sign-in redirect).");
    }
    return response;
  }
  return {
    origin,
    async json(route: string, init: RequestInit = {}, timeoutMs = 30_000): Promise<SiteReply> {
      const response = await send(route, init, timeoutMs);
      let body: any = null;
      try {
        body = await response.json();
      } catch {}
      if (response.status === 401 || response.status === 403)
        throw siteFailure("SITE_AUTH", "The site did not accept the bridge credential (" + response.status + ").");
      return { status: response.status, body };
    },
    async bytes(route: string, timeoutMs = 300_000) {
      const response = await send(route, {}, timeoutMs);
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
export type Site = ReturnType<typeof siteClient>;

export const unreachable = (error: unknown, signal: AbortSignal) => {
  if (error instanceof BriefingDraftFailed) return error;
  signal.throwIfAborted();
  return siteFailure("SITE_UNREACHABLE", "The briefing site could not be reached (" + errorMessage(error) + ").");
};

export const unknownContent = (projectId: string) =>
  siteFailure("UNKNOWN_CONTENT", "The site's latest snapshot has no card " + projectId + ".");

function manifestOf(body: any, projectId: string): DraftManifest {
  if (body && body.contentId === projectId && isDraftRevision(body.revision) && Number.isSafeInteger(body.video?.bytes) &&
    typeof body.hasCover === "boolean" && (body.copy === null || typeof body.copy === "string") && typeof body.updatedAt === "string")
    return body as DraftManifest;
  throw siteFailure("SITE_RESPONSE_INVALID", "The site answered a draft this version does not understand.");
}

/** The card's active draft, or null. An older Worker without drafts also answers 404 here. */
export async function readManifest(site: Site, projectId: string, signal: AbortSignal): Promise<DraftManifest | null> {
  let reply: SiteReply;
  try {
    reply = await site.json(draftPath(projectId));
  } catch (error) {
    throw unreachable(error, signal);
  }
  if (reply.status === 200) return manifestOf(reply.body, projectId);
  if (reply.status === 404 && reply.body?.error === "UNKNOWN_CONTENT") throw unknownContent(projectId);
  if (reply.status === 404) return null;
  throw siteFailure("SITE_ERROR", "The site answered " + reply.status + (reply.body?.error ? " " + reply.body.error : "") + ".", { status: reply.status });
}

export const draftSummary = (manifest: DraftManifest) => ({
  revision: manifest.revision,
  video: manifest.video,
  hasCover: manifest.hasCover,
  copyBytes: manifest.copy === null ? 0 : Buffer.byteLength(manifest.copy),
  updatedAt: manifest.updatedAt,
});
