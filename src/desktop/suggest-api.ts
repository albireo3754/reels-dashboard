import {
  creditAnswerJson,
  creditHeaders,
  creditProviders,
  creditRequestBody,
  creditReserveUsd,
  creditUsageUsd,
} from "../shared/lib/credit-provider";
import { buildSuggestPrompt, SUGGEST_LIMITS, type InlineSuggestInput } from "../shared/inline-suggest";
import type { ApiCreditGuard } from "./api-credit";

/**
 * Optional API-credit path for "✦ 추천 받기". It answers with the same `{suggestions:[{text}]}` shape as
 * the Codex call, or `undefined` so the caller uses the Codex path unchanged. Off unless
 * REELS_SUGGEST_API names a provider and the credit guard hands out a lease (official key and this
 * feature's switch; the balance is never checked). One provider, one attempt per request: no retry
 * and no second provider.
 */
const MAX_OUTPUT_TOKENS = 800;
const COOLDOWN_MS = 10 * 60_000;
const REMEMBERED_IDS = 500;

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["suggestions"],
  properties: {
    suggestions: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } },
    },
  },
} as const;

export type SuggestApiOutput = { suggestions: { text: string }[] };
export type SuggestApi = (input: InlineSuggestInput, signal: AbortSignal) => Promise<SuggestApiOutput | undefined>;

function readOutput(value: unknown): SuggestApiOutput | undefined {
  const list = (value as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(list) || list.length > SUGGEST_LIMITS.count) return;
  if (!list.every((item) => typeof item?.text === "string" && item.text.length > 0)) return;
  return { suggestions: list.map((item) => ({ text: item.text as string })) };
}

export function createSuggestApi(
  guard: Pick<ApiCreditGuard, "reserveLease" | "settle">,
  options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; now?: () => number; warn?: (message: string) => void } = {},
): SuggestApi {
  const env = options.env ?? process.env;
  const request = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const billed = new Set<string>();
  let pausedUntil = 0;
  return async (input, signal) => {
    const provider = env.REELS_SUGGEST_API;
    if (provider !== "openai" && provider !== "claude") return;
    signal.throwIfAborted();
    // The same request id is never billed twice. After a failure the provider is left alone for a while
    // so that, while it is down, each suggestion does not wait up to the 20 s timeout before the Codex path.
    if (billed.has(input.id) || now() < pausedUntil) return;
    billed.add(input.id);
    if (billed.size > REMEMBERED_IDS) billed.delete(billed.values().next().value!);

    const prices = creditProviders[provider];
    const prompt = buildSuggestPrompt(input);
    const upperUsd = creditReserveUsd(prompt, MAX_OUTPUT_TOKENS, prices);
    const lease = await guard.reserveLease(provider, upperUsd, "inline-suggest").catch(() => undefined);
    if (!lease) return;
    if (signal.aborted) {
      await guard.settle(provider, lease.id, 0).catch(() => false); // nothing was sent
      signal.throwIfAborted();
    }

    const configured = Number(env.REELS_SUGGEST_API_TIMEOUT_MS ?? 20_000);
    const timeoutMs = Number.isInteger(configured) && configured >= 1000 && configured <= 60_000 ? configured : 20_000;
    let reason = "network";
    try {
      const response = await request(prices.endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
        headers: creditHeaders(provider, lease.key),
        body: JSON.stringify(creditRequestBody(provider, {
          prompt, maxOutputTokens: MAX_OUTPUT_TOKENS, schema,
          name: "inline_suggestions", description: "Return the suggestions.",
        }, prices)),
      });
      reason = `HTTP ${response.status}`;
      if (response.ok) {
        reason = "unreadable response";
        const data: any = await response.json();
        const actualUsd = creditUsageUsd(data?.usage, prices);
        // Billed whether or not the answer is usable, so settle before reading it.
        if (actualUsd !== undefined)
          await guard.settle(provider, lease.id, actualUsd).catch(() => false);
        const output = readOutput(creditAnswerJson(provider, data));
        if (output) return output;
      }
    } catch { /* Provider details can carry credential-dependent text: only the reason below is logged. */ }
    // A cancelled or timed-out suggestion must not start the Codex path as a second paid call.
    signal.throwIfAborted();
    pausedUntil = now() + COOLDOWN_MS; // circuit breaker: Codex answers alone until the cooldown ends
    warn(`Inline suggestion API (${provider}) failed: ${reason}. Using the Codex path.`);
    return;
  };
}
