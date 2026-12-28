import { lstat, mkdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { z } from "zod";
import { creditProviderList, type CreditProvider } from "../../domain/credit/api-credit";
import {
  apiAddressNames, apiKeyIssue, apiKeyNames, pastedApiKey,
  type ApiKeyBlock, type ApiKeyRead, type ApiKeySaveResult, type ApiKeySource, type ApiKeyStatus,
} from "../../domain/credit/api-key";
import { isMissing, writeJsonAtomic } from "../../shared/node/fs";
import { readPrivateFile } from "../../shared/node/private-file";

const baseUrl = { openai: "https://api.openai.com/v1", claude: "https://api.anthropic.com/v1" } as const;
/** In the app profile, next to the credit ledger: the app writes it, and the `reels blog-outreach` CLI reads the same profile. */
const STORED_FILE = "api-keys.json";
const STORED_LIMIT = 16 * 1024;
/** Less of a short key is secret, so no part of it is shown. */
const TAIL_FROM = 24;

type Env = NodeJS.ProcessEnv;
/** A read with the key itself. It stays in the backend; `ApiKeyRead` is the part a screen may see. */
type KeyRead = { read: ApiKeyRead; key?: string };
type Stored = "missing" | "unreadable" | Record<string, unknown>;

const nothing: KeyRead = { read: { source: null, tail: "" } };
const blocked = (source: ApiKeySource, block: ApiKeyBlock): KeyRead => ({ read: { source, tail: "", block } });

/** Never re-target a provider-compatible proxy's key to the official API. */
function officialAddress(provider: CreditProvider, address: string | undefined): boolean {
  if (!address) return true;
  try {
    const parsed = new URL(address);
    return !(parsed.username || parsed.password || parsed.search || parsed.hash) &&
      parsed.origin === new URL(baseUrl[provider]).origin &&
      ["", "/", "/v1", "/v1/"].includes(parsed.pathname);
  } catch { return false; }
}

function judge(provider: CreditProvider, source: ApiKeySource, value: unknown, address: string | undefined): KeyRead {
  if (value === undefined || value === "") return nothing;
  const key = typeof value === "string" ? value.trim() : "";
  if (!officialAddress(provider, address)) return blocked(source, "unofficial-address");
  if (apiKeyIssue(provider, key)) return blocked(source, "format");
  return { key, read: { source, tail: key.length < TAIL_FROM ? "" : key.slice(-4) } };
}

const namedFile = (env: Env) => env.REELS_API_CREDENTIALS_FILE ?? env.REELS_MEETING_CREDENTIALS_FILE;

async function readKeyFile(provider: CreditProvider, env: Env, file: string, named: boolean): Promise<KeyRead> {
  if (!path.isAbsolute(file)) return blocked("file", "missing-file");
  let config: Record<string, string | undefined>;
  try {
    config = parseEnv(await readPrivateFile(file, 128 * 1024));
  } catch (error) {
    if (!isMissing(error)) return blocked("file", "unsafe-file");
    return named ? blocked("file", "missing-file") : nothing;
  }
  const address = apiAddressNames[provider];
  return judge(provider, "file", config[apiKeyNames[provider]], config[address] ?? env[address]);
}

/** The environment, else the default file. Each provider is decided on its own. */
async function readUnsavedKey(provider: CreditProvider, env: Env): Promise<KeyRead> {
  const value = env[apiKeyNames[provider]];
  if (value) return judge(provider, "env", value, env[apiAddressNames[provider]]);
  // An empty file name turns the default file off.
  if (namedFile(env) !== undefined) return nothing;
  return readKeyFile(provider, env, path.join(os.homedir(), ".config", "reels-dashboard", "meeting-credentials.env"), false);
}

async function readStored(root: string): Promise<Stored> {
  try {
    const value: unknown = JSON.parse(await readPrivateFile(path.join(root, STORED_FILE), STORED_LIMIT));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : "unreadable";
  } catch (error) { return isMissing(error) ? "missing" : "unreadable"; }
}

/**
 * The one lookup behind both the calls and the settings screen. In order: the file named by
 * REELS_API_CREDENTIALS_FILE (older name REELS_MEETING_CREDENTIALS_FILE), the key saved in the settings,
 * the environment, the default file. A source that has a value but an unusable one ends the search:
 * a call is never quietly billed to the key of another source.
 */
async function lookUp(provider: CreditProvider, env: Env, root?: string): Promise<KeyRead & Omit<ApiKeyStatus, "active">> {
  const named = namedFile(env);
  const stored = root === undefined ? "missing" : await readStored(root);
  const entry = typeof stored === "object" && Object.hasOwn(stored, provider) ? stored[provider] : undefined;
  const hasEntry = stored === "unreadable" || entry !== undefined;
  const rest = named ? await readKeyFile(provider, env, named, true) : await readUnsavedKey(provider, env);
  const used = named || !hasEntry ? rest
    : stored === "unreadable" ? blocked("settings", "stored-unreadable")
    // An entry is there, so an empty one is a bad value rather than no key.
    : judge(provider, "settings", entry || " ", env[apiAddressNames[provider]]);
  return { ...used, provider, stored: hasEntry, fallback: rest.read, pinned: Boolean(named) };
}

/** The official console key calls use for a provider. `root` is the app profile that holds the key saved in the settings. */
export async function officialApiKey(provider: CreditProvider, env: Env = process.env, root?: string): Promise<string | undefined> {
  return (await lookUp(provider, env, root)).key;
}

export const apiKeyProviderInput = z.enum(creditProviderList);
/** IPC input for `ApiKeySettings.save`. */
export const apiKeyInput = z.object({ provider: apiKeyProviderInput, value: z.string().max(4096) }).strict();

/** The keys pasted in the settings screen. Answers carry a source and the last 4 characters, never a key, a path or a system error. */
export class ApiKeySettings {
  // The app is the only writer, so this queue is enough to keep two saves from losing one another.
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private root: string, private env: Env = process.env) {}

  status(): Promise<ApiKeyStatus[]> {
    return Promise.all(creditProviderList.map(async id => {
      const { read: active, provider, stored, fallback, pinned } = await lookUp(id, this.env, this.root);
      return { provider, active, stored, fallback, pinned };
    }));
  }
  async save(provider: CreditProvider, text: string): Promise<ApiKeySaveResult> {
    if (namedFile(this.env)) return { ok: false, issue: "pinned" };
    const pasted = pastedApiKey(provider, text);
    if ("issue" in pasted) return { ok: false, issue: pasted.issue };
    return this.change(stored => ({ ...(typeof stored === "object" ? stored : {}), [provider]: pasted.key }));
  }
  remove(provider: CreditProvider): Promise<ApiKeySaveResult> {
    return this.change(stored => {
      if (typeof stored !== "object") return {};
      const { [provider]: _removed, ...others } = stored;
      return others;
    });
  }
  /** Rename a finished file into place, so a failed write leaves the saved keys as they were. */
  private change(next: (stored: Stored) => Record<string, unknown>): Promise<ApiKeySaveResult> {
    const operation = this.queue.then(async (): Promise<ApiKeySaveResult> => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const folder = await lstat(this.root);
      if (!folder.isDirectory() || (folder.mode & 0o022)) return { ok: false, issue: "not-saved" };
      const file = path.join(this.root, STORED_FILE);
      const value = next(await readStored(this.root));
      if (Object.keys(value).length) await writeJsonAtomic(file, value, { mode: 0o600 });
      else await unlink(file).catch(error => { if (!isMissing(error)) throw error; });
      return { ok: true, keys: await this.status() };
    }).catch((): ApiKeySaveResult => ({ ok: false, issue: "not-saved" }));
    this.queue = operation;
    return operation;
  }
}
