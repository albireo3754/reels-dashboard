import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";

export type LlmClientOptions = {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Enforces `redirect: "error"` on every SDK request and resolves `globalThis.fetch`
 * dynamically when no custom fetcher is passed (preserving test stubs).
 */
export function noRedirectFetch(fetcher?: typeof fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("data:")) {
      return globalThis.fetch(input, init);
    }
    const targetFetch = fetcher ?? globalThis.fetch;
    return targetFetch(input, { ...init, redirect: "error" });
  }) as typeof fetch;
}

/** Shared OpenAI SDK factory with retries disabled to prevent duplicate billing. */
export function createOpenAIClient(options: LlmClientOptions): OpenAI {
  return new OpenAI({
    apiKey: options.apiKey,
    maxRetries: 0,
    timeout: options.timeoutMs,
    fetch: noRedirectFetch(options.fetch),
  });
}

/** Shared Anthropic SDK factory with retries disabled to prevent duplicate billing. */
export function createAnthropicClient(options: LlmClientOptions): Anthropic {
  return new Anthropic({
    apiKey: options.apiKey,
    maxRetries: 0,
    timeout: options.timeoutMs,
    fetch: noRedirectFetch(options.fetch),
  });
}

/** Extracts only HTTP status and short safe error code; never exposes provider message bodies. */
export function extractSdkErrorInfo(error: unknown): { status?: number; code?: string } {
  const err = error as {
    status?: unknown;
    code?: unknown;
    error?: { code?: unknown; type?: unknown };
  } | null;
  const status = typeof err?.status === "number" && Number.isInteger(err.status) ? err.status : undefined;
  const rawCode = err?.code ?? err?.error?.code ?? err?.error?.type;
  const code = typeof rawCode === "string" && /^[a-z0-9_.-]{1,60}$/i.test(rawCode) ? rawCode : undefined;
  return { status, code };
}
