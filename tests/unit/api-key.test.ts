import test from "node:test";
import assert from "node:assert/strict";
import { apiKeyIssue, pastedApiKey, type ApiKeyPasteIssue } from "../../src/domain/credit/api-key";
import type { CreditProvider } from "../../src/domain/credit/api-credit";

const body = (length: number) => "a".repeat(length);
const openai = "sk-proj-" + body(40);
const claude = "sk-ant-api03-" + body(40);
const claudeWithoutMarker = "sk-ant-" + body(99);

test("a bare key, a dotenv line and an exported quoted line give the same key", () => {
  for (const [provider, name, key] of [["openai", "OPENAI_API_KEY", openai], ["claude", "ANTHROPIC_API_KEY", claude], ["claude", "ANTHROPIC_API_KEY", claudeWithoutMarker]] as const)
    for (const text of [key, `  \n${key}\r\n`, `${name}=${key}`, `export ${name}="${key}"\n`, `'${key}'`, `${name} = ' ${key} '`])
      assert.deepEqual(pastedApiKey(provider, text), { key }, text.slice(0, 24));
});

const refused: [CreditProvider, ApiKeyPasteIssue, string[]][] = [
  ["openai", "empty", ["", " \n ", "OPENAI_API_KEY=", '""']],
  ["openai", "other-provider", [claude, "ANTHROPIC_API_KEY=" + openai, "sk-ant-"]],
  ["claude", "other-provider", [openai, "export OPENAI_API_KEY=" + claude]],
  ["openai", "whitespace", [openai + " " + body(4), openai + "\n" + openai, `OPENAI_API_KEY=${openai}\nOTHER=1`]],
  ["claude", "not-api-key", ["admin01", "oat01", "ort01", "oauth", "svc", "workload"].map((kind) => `sk-ant-${kind}-${body(91)}`)],
  ["openai", "not-api-key", ["sk-admin-" + body(40)]],
  ["openai", "joined", [openai + openai, "sk-proj-abcd" + openai, openai + claude]],
  ["claude", "joined", [claude + claude, claudeWithoutMarker + claude, claude + openai]],
  ["openai", "cut", ["sk-proj-", "sk-proj-" + body(19), "sk-proj-" + body(20) + "…", "sk-proj-abc...wxyz", "sk-...wxyz", "sk-proj-****" + body(30)]],
  ["claude", "cut", ["sk-ant-api03-" + body(5), "sk-ant-" + body(98), "sk-ant-api03-abc...wxyz"]],
  ["openai", "format", ["hello", "sk-" + body(40), "sk-svcacct-" + body(40), openai + "/", openai + "한"]],
  ["claude", "format", ["hello", "sk-ant-" + body(100), claude + "+"]],
];
for (const [provider, issue, texts] of refused)
  test(`${provider}: ${issue} is told apart`, () => {
    for (const text of texts) assert.deepEqual(pastedApiKey(provider, text), { issue }, text.slice(0, 30));
  });

test("every pasted key that is accepted is a key that calls accept", () => {
  const bodies = ["", "api", "api03-", "admin", "-", "_"].flatMap((start) => [0, 19, 20, 40, 98, 99, 100, 300].map((n) => start + body(n)));
  let accepted = 0;
  for (const provider of ["openai", "claude"] as const)
    for (const prefix of ["", "sk-", "sk-proj-", "sk-ant-"])
      for (const rest of bodies) {
        const pasted = pastedApiKey(provider, prefix + rest);
        if (!("key" in pasted)) continue;
        accepted++;
        assert.equal(apiKeyIssue(provider, pasted.key), undefined, prefix + rest.slice(0, 12));
      }
  assert.ok(accepted > 20);
});

test("the rule for calls still takes the short keys that a paste refuses", () => {
  assert.equal(apiKeyIssue("openai", "sk-proj-fake"), undefined);
  assert.equal(apiKeyIssue("claude", "sk-ant-apifake"), undefined);
  assert.equal(apiKeyIssue("openai", ""), "format");
});
