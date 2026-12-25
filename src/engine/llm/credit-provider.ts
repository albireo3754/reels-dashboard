/**
 * One paid JSON request against a provider the credit guard approved: the pinned model and list
 * prices, the reservation bound, the request body, the answer and the settled cost.
 *
 * Every paid path sends through here — the app's meeting summaries and inline suggestions, and
 * `reels blog-outreach grade` (a second process, run with bun) — so a model or price change lands in
 * one place. Costs are deliberately conservative reservations, not billing receipt values.
 */

import { createAnthropicClient, createOpenAIClient, extractSdkErrorInfo } from "./llm-sdk";
import type { CreditProvider } from "../../domain/credit/provider";

/**
 * The exact model IDs and list prices (USD per million tokens) every path is pinned to. Not
 * configurable: a value from a page or IPC never reaches these numbers.
 */
export const creditProviders = {
  openai: {
    endpoint: "https://api.openai.com/v1/responses",
    model: "gpt-4.1-mini-2025-04-14",
    input: 0.4,
    output: 1.6,
  },
  claude: {
    endpoint: "https://api.anthropic.com/v1/messages",
    model: "claude-haiku-4-5-20251001",
    input: 1,
    output: 5,
  },
} as const;

export type CreditPrice = (typeof creditProviders)[CreditProvider];

/** The headers a leased key is sent with; the caller never builds them per provider. */
export function creditHeaders(
  provider: CreditProvider,
  key: string,
): Record<string, string> {
  return provider === "openai"
    ? { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }
    : {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      };
}

/**
 * The upper bound reserved before sending. Deliberately high: two tokens per UTF-8 byte plus
 * overhead, and the full output allowance. A reservation is an upper bound, so an overshoot only
 * holds the balance estimate until the settle line replaces it.
 */
export function creditReserveUsd(
  prompt: string,
  maxOutputTokens: number,
  prices: CreditPrice,
): number {
  const boundedTokens = Buffer.byteLength(prompt, "utf8") * 2 + 2048;
  return (
    (boundedTokens * prices.input + maxOutputTokens * prices.output) / 1_000_000
  );
}

/** What the caller wants back: one strict JSON object, named in the schema or the tool call. */
export type CreditJsonRequest = {
  prompt: string;
  maxOutputTokens: number;
  schema: Readonly<Record<string, unknown>>;
  /** Schema or tool name, and the tool description Claude reads. */
  name: string;
  description: string;
};

/** The request body that asks either provider for one strict JSON object. */
export function creditRequestBody(
  provider: CreditProvider,
  request: CreditJsonRequest,
  prices: CreditPrice,
): Record<string, unknown> {
  const { prompt, maxOutputTokens, schema, name, description } = request;
  return provider === "openai"
    ? {
        model: prices.model,
        input: prompt,
        max_output_tokens: maxOutputTokens,
        store: false,
        text: {
          format: { type: "json_schema", name, strict: true, schema },
        },
      }
    : {
        model: prices.model,
        max_tokens: maxOutputTokens,
        messages: [{ role: "user", content: prompt }],
        tools: [{ name, description, input_schema: schema }],
        tool_choice: { type: "tool", name },
      };
}

/**
 * The JSON the answer carries, or undefined when the provider stopped short of it. Only the
 * schema/tool payload is read; provider wording never reaches a log or the caller.
 */
export function creditAnswerJson(
  provider: CreditProvider,
  // Provider JSON: only the fields read below are a contract.
  data: any,
): unknown {
  return provider === "openai"
    ? data?.status === "completed"
      ? JSON.parse(
          data.output
            .flatMap((item: any) =>
              item.type === "message" ? (item.content ?? []) : [],
            )
            .filter((block: any) => block.type === "output_text")
            .map((block: any) => block.text)
            .join(""),
        )
      : undefined
    : data?.stop_reason === "tool_use"
      ? data.content.find((block: any) => block.type === "tool_use")?.input
      : undefined;
}

/**
 * What the request cost in USD from the usage line, or undefined when the usage line has no usable
 * counts. Billed whether or not the answer is usable, so callers settle before reading it. Claude
 * reports cache writes and reads separately and bills both as input; OpenAI omits those fields.
 */
export function creditUsageUsd(
  // Provider JSON: only the usage fields read below are a contract.
  usage: any,
  prices: CreditPrice,
): number | undefined {
  const input = usage?.input_tokens;
  const output = usage?.output_tokens;
  if (![input, output].every((count) => Number.isFinite(count) && count >= 0))
    return undefined;
  const cached =
    (Number(usage.cache_creation_input_tokens) || 0) +
    (Number(usage.cache_read_input_tokens) || 0);
  return ((input + cached) * prices.input + output * prices.output) / 1_000_000;
}

export type CreditJsonResult =
  | { ok: true; answer: unknown; usageUsd: number | undefined }
  | { ok: false; reason: string; usageUsd?: number };

/**
 * Executes a single strict-JSON credit request via the official OpenAI or Anthropic SDK.
 * Retries are disabled and redirects are rejected at the transport layer.
 */
export async function completeCreditJson(
  provider: CreditProvider,
  apiKey: string,
  request: CreditJsonRequest,
  options: { fetch?: typeof fetch; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<CreditJsonResult> {
  const prices = creditProviders[provider];
  const { prompt, maxOutputTokens, schema, name, description } = request;
  let response: Response;
  try {
    if (provider === "openai") {
      const client = createOpenAIClient({ apiKey, fetch: options.fetch, timeoutMs: options.timeoutMs });
      response = await client.responses.create(
        {
          model: prices.model,
          input: prompt,
          max_output_tokens: maxOutputTokens,
          store: false,
          text: {
            format: {
              type: "json_schema",
              name,
              strict: true,
              schema: schema as Record<string, unknown>,
            },
          },
        },
        options.signal ? { signal: options.signal } : undefined,
      ).asResponse();
    } else {
      const client = createAnthropicClient({ apiKey, fetch: options.fetch, timeoutMs: options.timeoutMs });
      response = await client.messages.create(
        {
          model: prices.model,
          max_tokens: maxOutputTokens,
          messages: [{ role: "user", content: prompt }],
          tools: [
            {
              name,
              description,
              input_schema: schema as { type: "object"; [key: string]: unknown },
            },
          ],
          tool_choice: { type: "tool", name },
        },
        options.signal ? { signal: options.signal } : undefined,
      ).asResponse();
    }
  } catch (error) {
    const { status } = extractSdkErrorInfo(error);
    return { ok: false, reason: status !== undefined ? `http ${status}` : "network" };
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { ok: false, reason: "bad-response" };
  }

  const usageUsd = creditUsageUsd((data as { usage?: unknown } | null)?.usage, prices);
  try {
    return { ok: true, answer: creditAnswerJson(provider, data), usageUsd };
  } catch {
    return { ok: false, reason: "bad-response", usageUsd };
  }
}
