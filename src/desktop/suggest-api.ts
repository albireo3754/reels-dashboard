import { buildSuggestPrompt, SUGGEST_LIMITS, type InlineSuggestInput } from "../shared/inline-suggest";
import type { MeetingCreditGuard } from "./meeting-credit";
import { summaryProviders } from "./meeting-notes";

/**
 * Optional API-credit path for "✦ 추천 받기". It answers with the same `{suggestions:[{text}]}` shape as
 * the Codex call, or `undefined` so the caller uses the Codex path unchanged. Off unless
 * REELS_SUGGEST_API names a provider and the credit guard confirms an official key and a fresh,
 * exclusive credit balance. One provider, one attempt per request: no retry and no second provider.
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
  guard: Pick<MeetingCreditGuard, "reserveLease" | "settle">,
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
    // The same request id is never billed twice, and a failing provider is left alone for a while so
    // retained reservations cannot drain the local balance estimate.
    if (billed.has(input.id) || now() < pausedUntil) return;
    billed.add(input.id);
    if (billed.size > REMEMBERED_IDS) billed.delete(billed.values().next().value!);

    const prices = summaryProviders[provider];
    const prompt = buildSuggestPrompt(input);
    // Deliberately high upper bound: two tokens per byte plus overhead.
    const upperUsd = ((Buffer.byteLength(prompt, "utf8") * 2 + 2048) * prices.input + MAX_OUTPUT_TOKENS * prices.output) / 1_000_000;
    const lease = await guard.reserveLease(provider, upperUsd, true).catch(() => undefined);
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
        headers: provider === "openai"
          ? { Authorization: `Bearer ${lease.key}`, "Content-Type": "application/json" }
          : { "x-api-key": lease.key, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
        body: JSON.stringify(provider === "openai"
          ? {
            model: prices.model, input: prompt, max_output_tokens: MAX_OUTPUT_TOKENS, store: false,
            text: { format: { type: "json_schema", name: "inline_suggestions", strict: true, schema } },
          }
          : {
            model: prices.model, max_tokens: MAX_OUTPUT_TOKENS, messages: [{ role: "user", content: prompt }],
            tools: [{ name: "inline_suggestions", description: "Return the suggestions.", input_schema: schema }],
            tool_choice: { type: "tool", name: "inline_suggestions" },
          }),
      });
      reason = `HTTP ${response.status}`;
      if (response.ok) {
        reason = "unreadable response";
        const data: any = await response.json();
        const usage = data?.usage;
        const tokens = [usage?.input_tokens, usage?.output_tokens];
        if (tokens.every((count) => Number.isFinite(count) && count >= 0)) {
          const cached = (Number(usage.cache_creation_input_tokens) || 0) + (Number(usage.cache_read_input_tokens) || 0);
          // Billed whether or not the answer is usable, so settle before reading it.
          await guard.settle(provider, lease.id, ((tokens[0] + cached) * prices.input + tokens[1] * prices.output) / 1_000_000)
            .catch(() => false);
        }
        const output = provider === "openai"
          ? data?.status === "completed"
            ? readOutput(JSON.parse(data.output.flatMap((item: any) => item.type === "message" ? item.content ?? [] : [])
              .filter((block: any) => block.type === "output_text").map((block: any) => block.text).join("")))
            : undefined
          : data?.stop_reason === "tool_use"
            ? readOutput(data.content.find((block: any) => block.type === "tool_use")?.input)
            : undefined;
        if (output) return output;
      }
    } catch { /* Provider details can carry credential-dependent text: only the reason below is logged. */ }
    // A cancelled or timed-out suggestion must not start the Codex path as a second paid call.
    signal.throwIfAborted();
    pausedUntil = now() + COOLDOWN_MS;
    warn(`Inline suggestion API (${provider}) failed: ${reason}. Using the Codex path.`);
    return;
  };
}
