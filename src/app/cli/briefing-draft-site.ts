import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { draftPath, isDraftRevision, type DraftManifest } from "../../../packages/briefing/model";
import { errorMessage } from "../../shared/lib/errors";
import { CliError } from "./outcome";
import {
  fail,
  localFailure,
  repositoryRoot,
  type AgentCall,
  type BriefingDraftScope,
  type Card,
  type Credential,
  type Link,
  type Resource,
  type SiteReply,
} from "./briefing-draft-types";
import type { CliIO } from "./tool-command";

const run = promisify(execFile);

const bridgeAgent = "com.rosy.reels-mobile-bridge";
/** The Keychain account the bridge LaunchAgent passes to bridge.mjs. */
async function bridgeAccount(env: NodeJS.ProcessEnv) {
  if (env.REELS_BRIDGE_KEYCHAIN_ACCOUNT) return env.REELS_BRIDGE_KEYCHAIN_ACCOUNT;
  const plist = path.join(homedir(), "Library/LaunchAgents", bridgeAgent + ".plist");
  try {
    const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]);
    const args: unknown = JSON.parse(stdout).ProgramArguments;
    if (Array.isArray(args)) {
      const index = args.findIndex((arg) => typeof arg === "string" && arg.endsWith("mobile-briefing/bridge.mjs"));
      const account = index < 0 ? undefined : args[index + 1];
      if (typeof account === "string" && account) return account;
    }
  } catch {}
  return null;
}

const unavailable = (message: string) =>
  localFailure("CREDENTIAL_UNAVAILABLE", message, {
    hint: "The bridge's site address and key come from the Keychain (the " + bridgeAgent + " LaunchAgent names the account). Tests set REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE (0600). Never pass a key as an argument.",
  });

function siteOrigin(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw unavailable("The bridge credential has no valid site address.");
  }
  const loopback = parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !loopback) throw unavailable("The site address must be https.");
  return parsed.origin;
}

/** The same sources as scripts/mobile-briefing/bridge.mjs: an injected URL and key file, or the Keychain helper. */
export async function readCredential({ env, script }: CliIO): Promise<Credential> {
  const url = env.REELS_BRIDGE_URL,
    keyFile = env.REELS_BRIDGE_KEY_FILE;
  if (url || keyFile) {
    if (!url || !keyFile) throw unavailable("REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE go together.");
    const info = await lstat(keyFile).catch(() => null);
    if (!info?.isFile() || info.mode & 0o077) throw unavailable("REELS_BRIDGE_KEY_FILE must be a private (0600) regular file.");
    const token = (await readFile(keyFile, "utf8")).trim();
    if (!token) throw unavailable("REELS_BRIDGE_KEY_FILE is empty.");
    return { url, token };
  }
  const root = await repositoryRoot(script);
  const helper = env.REELS_BRIDGE_KEYCHAIN_HELPER ?? (root ? path.join(root, "artifacts/mobile-bridge/keychain") : null);
  const account = await bridgeAccount(env);
  if (!helper || !account) throw unavailable("The mobile bridge is not set up on this Mac: no Keychain helper or no bridge LaunchAgent.");
  try {
    const { stdout } = await run(helper, ["read", account], { maxBuffer: 64 * 1024 });
    const value = JSON.parse(stdout) as Partial<Credential>;
    if (typeof value.url !== "string" || typeof value.token !== "string" || !value.token) throw new Error("incomplete");
    return { url: value.url, token: value.token };
  } catch {
    // The helper's own output can name the account; none of it is repeated.
    throw unavailable("The Keychain helper could not read the bridge credential.");
  }
}

export function siteClient(credential: Credential, fetcher: typeof fetch, scope: BriefingDraftScope) {
  const origin = siteOrigin(credential.url);
  const headers = { "OAI-Sites-Authorization": "Bearer " + credential.token, "X-Reels-Bridge-Key": credential.token };
  async function send(route: string, init: RequestInit, timeoutMs: number): Promise<Response> {
    const response = await fetcher(new URL(route, origin), {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      redirect: "manual",
      signal: AbortSignal.any([scope.signal, AbortSignal.timeout(timeoutMs)]),
    });
    // The Sites front door answers a sign-in redirect when it does not accept the service token.
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw fail("SITE_AUTH", "The site did not accept the bridge credential (it answered a sign-in redirect).");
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
        throw fail("SITE_AUTH", "The site did not accept the bridge credential (" + response.status + ").");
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

export const unreachable = (error: unknown, scope: BriefingDraftScope) => {
  if (error instanceof CliError) return error;
  scope.signal.throwIfAborted();
  return fail("SITE_UNREACHABLE", "The briefing site could not be reached (" + errorMessage(error) + ").", { retry: "safe" });
};

export const unknownContent = (projectId: string, where: "dashboard" | "site") =>
  fail("UNKNOWN_CONTENT", where === "dashboard"
    ? "No dashboard card has the id " + projectId + ". A draft goes on an existing card; this command never creates one."
    : "The site's latest snapshot has no card " + projectId + ".", {
    next: ["reels list-projects"],
    ...(where === "site" ? { hint: "A card made a moment ago reaches the site with the next sync (about a minute, with the app and the bridge running). Capture groups (capture:...) take no draft." } : {}),
  });

function manifestOf(body: any, projectId: string): DraftManifest {
  if (body && body.contentId === projectId && isDraftRevision(body.revision) && Number.isSafeInteger(body.video?.bytes) &&
    typeof body.hasCover === "boolean" && (body.copy === null || typeof body.copy === "string") && typeof body.updatedAt === "string")
    return body as DraftManifest;
  throw fail("SITE_RESPONSE_INVALID", "The site answered a draft this version does not understand.", { retry: "inspect_first", writeOutcome: "unknown" });
}

/** The card's active draft, or null. An older Worker without drafts also answers 404 here. */
export async function readManifest(site: Site, projectId: string, scope: BriefingDraftScope): Promise<DraftManifest | null> {
  let reply: SiteReply;
  try {
    reply = await site.json(draftPath(projectId));
  } catch (error) {
    throw unreachable(error, scope);
  }
  if (reply.status === 200) return manifestOf(reply.body, projectId);
  if (reply.status === 404 && reply.body?.error === "UNKNOWN_CONTENT") throw unknownContent(projectId, "site");
  if (reply.status === 404) return null;
  throw fail("SITE_ERROR", "The site answered " + reply.status + (reply.body?.error ? " " + reply.body.error : "") + ".", { retry: reply.status >= 500 ? "safe" : "no" });
}

export const draftSummary = (manifest: DraftManifest) => ({
  revision: manifest.revision,
  video: manifest.video,
  hasCover: manifest.hasCover,
  copyBytes: manifest.copy === null ? 0 : Buffer.byteLength(manifest.copy),
  updatedAt: manifest.updatedAt,
});

const agentCode = (error: unknown) => {
  const explicit = (error as { code?: unknown } | null)?.code;
  if (typeof explicit === "string") return explicit;
  const text = errorMessage(error);
  return text === "Unauthorized agent request" ? "APP_OFFLINE" : (/^([A-Z][A-Z0-9_]+)(?::|$)/.exec(text)?.[1] ?? "TOOL_ERROR");
};
const agentText = (error: unknown) => errorMessage(error).replace(/^[A-Z][A-Z0-9_]+:\s*/, "");

/** The card as the running app has it; null when the app cannot be called. */
export async function readCard(agent: AgentCall, projectId: string): Promise<Card | null> {
  try {
    return (await agent("reels_get_content", { projectId })) as Card;
  } catch (error) {
    const code = agentCode(error);
    if (code === "APP_OFFLINE") return null;
    if (code === "CONTENT_NOT_FOUND") throw unknownContent(projectId, "dashboard");
    throw fail(code, agentText(error), { next: ["reels status"] });
  }
}

const real = (file: string) => realpath(file).catch(() => path.resolve(file));
/** The wanted files the card does not link yet, under any role. */
export async function missingLinks(card: Card, wanted: Resource[]) {
  const linked = new Set(await Promise.all((card.project.resources ?? []).map((resource) => real(resource.path))));
  const missing: Resource[] = [];
  for (const resource of wanted) {
    const target = await real(resource.path);
    if (linked.has(target)) continue;
    linked.add(target);
    missing.push({ ...resource, path: target });
  }
  return missing;
}

export const added = (resources: Resource[]) => resources.map(({ role, label }) => ({ role, label }));

/** Adds the missing files to the existing card, keeping every other field as the app holds it. */
export async function linkCard(agent: AgentCall, projectId: string, wanted: Resource[], first: Card): Promise<Link> {
  let card = first;
  for (let attempt = 0; ; attempt++) {
    const missing = await missingLinks(card, wanted);
    if (!missing.length) return { state: "already", added: [] };
    const { project } = card;
    const content = {
      id: project.id, title: project.title, date: project.date, dateBasis: project.dateBasis, stage: project.stage,
      nextAction: project.nextAction ?? "", publicURL: project.publicURL ?? "", localNotes: project.localNotes ?? "",
      resources: [...(project.resources ?? []).map(({ role, path: file, label }) => ({ role, path: file, label })), ...missing],
    };
    try {
      await agent("reels_upsert_content", { content, expectedUpdatedAt: card.updatedAt });
      return { state: "linked", added: added(missing) };
    } catch (error) {
      const code = agentCode(error);
      if (code === "APP_OFFLINE") return { state: "offline" };
      // Another writer saved the dashboard in between: read the card again once, never overwrite blind.
      if (code === "STALE_DASHBOARD" && attempt === 0) {
        let fresh: Card | null;
        try {
          fresh = await readCard(agent, projectId);
        } catch (again) {
          return { state: "failed", code: agentCode(again), message: agentText(again) };
        }
        if (!fresh) return { state: "offline" };
        card = fresh;
        continue;
      }
      return { state: "failed", code, message: agentText(error) };
    }
  }
}
