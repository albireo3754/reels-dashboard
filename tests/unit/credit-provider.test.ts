import { test } from "node:test";
import assert from "node:assert/strict";
import {
  creditAnswerJson,
  creditHeaders,
  creditProviders,
  creditRequestBody,
  creditReserveUsd,
  creditUsageUsd,
} from "../../src/engine/llm/credit-provider";
import { meetingSummaryReserve, summaryProviders } from "../../src/backend/transcription/meeting-notes";

// Synthetic prompts and provider JSON only: nothing leaves the machine.

const prices = creditProviders.openai;
const schema = { type: "object", properties: { ok: { type: "boolean" } } } as const;
const request = { prompt: "자료", maxOutputTokens: 800, schema, name: "answer", description: "Return the answer." };

test("the app and the blog grading share one price table", () => {
  // A copy of the models or prices in another module would drift silently; this compares identity.
  assert.equal(summaryProviders, creditProviders);
  assert.equal(creditProviders.openai.endpoint, "https://api.openai.com/v1/responses");
  assert.equal(creditProviders.claude.endpoint, "https://api.anthropic.com/v1/messages");
});

test("each provider gets its own body and headers", () => {
  const openai = creditRequestBody("openai", request, creditProviders.openai);
  assert.deepEqual(openai, {
    model: creditProviders.openai.model,
    input: "자료",
    max_output_tokens: 800,
    store: false,
    text: { format: { type: "json_schema", name: "answer", strict: true, schema } },
  });
  const claude = creditRequestBody("claude", request, creditProviders.claude);
  assert.deepEqual(claude, {
    model: creditProviders.claude.model,
    max_tokens: 800,
    messages: [{ role: "user", content: "자료" }],
    tools: [{ name: "answer", description: "Return the answer.", input_schema: schema }],
    tool_choice: { type: "tool", name: "answer" },
  });
  assert.deepEqual(creditHeaders("openai", "k"), { Authorization: "Bearer k", "Content-Type": "application/json" });
  assert.deepEqual(creditHeaders("claude", "k"), {
    "x-api-key": "k", "anthropic-version": "2023-06-01", "Content-Type": "application/json",
  });
});

test("the reservation bound counts UTF-8 bytes of the prompt and the whole output allowance", () => {
  const short = creditReserveUsd("가", 100, prices);
  const long = creditReserveUsd("가".repeat(100), 100, prices);
  // 3 bytes for 가, then two tokens per byte plus 2048 overhead.
  assert.equal(short, ((3 * 2 + 2048) * prices.input + 100 * prices.output) / 1_000_000);
  assert.ok(long > short);
  // Meeting summaries reserve through the same formula and the provider's own shared price row.
  const input = { context: "", transcript: "가", allowCodexSession: false };
  assert.ok(meetingSummaryReserve("claude", input) > meetingSummaryReserve("openai", input));
  assert.equal(
    meetingSummaryReserve("openai", { ...input, transcript: "가".repeat(500) }) >
      meetingSummaryReserve("openai", input),
    true,
  );
});

test("a usage line without counts settles nothing; cache tokens are billed as input", () => {
  assert.equal(creditUsageUsd(undefined, prices), undefined);
  assert.equal(creditUsageUsd({ input_tokens: 10 }, prices), undefined);
  assert.equal(creditUsageUsd({ input_tokens: -1, output_tokens: 5 }, prices), undefined);
  assert.equal(creditUsageUsd({ input_tokens: 1_000, output_tokens: 100 }, prices), (1_000 * 0.4 + 100 * 1.6) / 1_000_000);
  const cached = creditUsageUsd(
    { input_tokens: 1_000, output_tokens: 100, cache_creation_input_tokens: 200, cache_read_input_tokens: 300 },
    prices,
  );
  assert.equal(cached, (1_500 * 0.4 + 100 * 1.6) / 1_000_000);
});

test("only a completed answer carries the JSON", () => {
  const answer = { scores: [1, 2] };
  const openai = (status: string) => ({
    status,
    output: [
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(answer) }] },
    ],
  });
  assert.deepEqual(creditAnswerJson("openai", openai("completed")), answer);
  assert.equal(creditAnswerJson("openai", openai("incomplete")), undefined);
  assert.equal(creditAnswerJson("openai", undefined), undefined);
  const claude = (stop: string) => ({
    stop_reason: stop,
    content: [{ type: "text", text: "thought" }, { type: "tool_use", name: "answer", input: answer }],
  });
  assert.deepEqual(creditAnswerJson("claude", claude("tool_use")), answer);
  assert.equal(creditAnswerJson("claude", claude("end_turn")), undefined);
});
