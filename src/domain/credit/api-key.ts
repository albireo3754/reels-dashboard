import type { CreditProvider } from "./provider";

/** Where the key a call uses comes from: saved in the settings screen, the process environment, or a dotenv file. */
export type ApiKeySource = "settings" | "env" | "file";
/** Why a pasted text is not saved. */
export type ApiKeyPasteIssue = "empty" | "other-provider" | "whitespace" | "not-api-key" | "joined" | "cut" | "format";
/** Why a source has something but calls do not use it. */
export type ApiKeyBlock = "format" | "unofficial-address" | "unsafe-file" | "missing-file" | "stored-unreadable";
export type ApiKeyRead = {
  /** null: no source has a key. */
  source: ApiKeySource | null;
  /** The last 4 characters of a usable key, or "" when there is none or it is too short to show a part of. */
  tail: string;
  block?: ApiKeyBlock;
};
/** What the settings screen may know about a provider's key. Never the key itself. */
export type ApiKeyStatus = {
  provider: CreditProvider;
  /** What calls use now. */
  active: ApiKeyRead;
  /** The settings hold an entry for this provider, or a key file nobody can read. */
  stored: boolean;
  /** What calls would use without the settings entry. */
  fallback: ApiKeyRead;
  /** The app was started with a named key file, which comes before the settings. */
  pinned: boolean;
};
export type ApiKeySaveResult =
  | { ok: true; keys: ApiKeyStatus[] }
  | { ok: false; issue: ApiKeyPasteIssue | "pinned" | "not-saved" };

/** The variable names of a key and its API address, in the environment and in a dotenv file. */
export const apiKeyNames = { openai: "OPENAI_API_KEY", claude: "ANTHROPIC_API_KEY" } as const satisfies Record<CreditProvider, string>;
export const apiAddressNames = { openai: "OPENAI_BASE_URL", claude: "ANTHROPIC_BASE_URL" } as const satisfies Record<CreditProvider, string>;

const claudeConsoleKey = /^sk-ant-(?:api[A-Za-z0-9_-]+|(?!admin|oat|ort|oauth|svc|workload)[A-Za-z0-9_-]{99})$/;

/** The rule a key must pass before a call uses it, whichever source it comes from. */
export function apiKeyIssue(provider: CreditProvider, key: string): "format" | undefined {
  if (!key || /\s/.test(key)) return "format";
  // Claude Console issues workspace keys with and without the older api marker.
  return (provider === "openai" ? key.startsWith("sk-proj-") : claudeConsoleKey.test(key)) ? undefined : "format";
}

const otherProvider = { openai: "claude", claude: "openai" } as const;
const keyPrefix = { openai: "sk-proj-", claude: "sk-ant-" } as const;
const notApiKey = { openai: /^sk-admin-/, claude: /^sk-ant-(?:admin|oat|ort|oauth|svc|workload)/ } as const;
/** Shorter than this after the prefix is a key that was cut while copying. It is not the providers' own length. */
const MIN_BODY = 20;
const CLAUDE_BODY = 99;

/**
 * The key in a pasted text: a bare key, or a `NAME=key` line with or without `export` and quotes.
 * Stricter than {@link apiKeyIssue}, so a key that passes here is always one that calls use.
 */
export function pastedApiKey(provider: CreditProvider, text: string): { key: string } | { issue: ApiKeyPasteIssue } {
  const line = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=([\s\S]*)$/.exec(text.trim());
  const value = (line ? line[2]! : text).trim();
  const key = (/^(["'])([\s\S]*)\1$/.exec(value)?.[2] ?? value).trim();
  const other = otherProvider[provider];
  if (!key) return { issue: "empty" };
  if (line?.[1] === apiKeyNames[other] || key.startsWith(keyPrefix[other])) return { issue: "other-provider" };
  if (/\s/.test(key)) return { issue: "whitespace" };
  if (notApiKey[provider].test(key)) return { issue: "not-api-key" };
  if (Object.values(keyPrefix).some((prefix) => key.includes(prefix, 1))) return { issue: "joined" };
  // A console lists a saved key as "sk-…abcd"; copying that gives a masked key whatever its prefix.
  if (/^sk-.*[….*•]/.test(key)) return { issue: "cut" };
  if (key.startsWith(keyPrefix[provider])) {
    const body = key.slice(keyPrefix[provider].length);
    const least = provider === "claude" && !body.startsWith("api") ? CLAUDE_BODY : MIN_BODY;
    if (body.length < least) return { issue: "cut" };
  }
  return /^[A-Za-z0-9_-]+$/.test(key) && !apiKeyIssue(provider, key) ? { key } : { issue: "format" };
}
