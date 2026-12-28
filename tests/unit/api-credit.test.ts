import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ApiCreditGuard, officialApiKey } from "../../src/backend/credit/api-credit";
import type { ApiCreditFeatureId, CreditProvider } from "../../src/domain/credit/api-credit";

const NOW = Date.parse("2026-11-22T10:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const keyEnv = { OPENAI_API_KEY: "sk-proj-fake-test", ANTHROPIC_API_KEY: "sk-ant-api03-fake-test" };
const snapshotName = "meeting-credit-observations.json";
const journalName = "meeting-credit-reservations.jsonl";
async function fixture<T>(fn: (root: string) => Promise<T>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "api-credit-test-"));
  try { return await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}
function snapshot(values: Record<string, unknown> = {}) {
  return {
    observedAt: iso(NOW - 1_000), expiresAt: iso(NOW + 25_000),
    totalUsd: 100, remainingUsd: 11, exclusiveSpend: true, ...values,
  };
}
function writeSnapshot(root: string, observations: unknown) {
  return writeFile(path.join(root, snapshotName), JSON.stringify(observations), { mode: 0o600 });
}
const reserveKey = (guard: ApiCreditGuard, provider: CreditProvider, usd: number, feature: ApiCreditFeatureId = "meeting-notes") =>
  guard.reserveLease(provider, usd, feature).then(lease => lease?.key);

test("an absent, stale, malformed or expired balance is shown as unknown and never stops a call", async () => fixture(async root => {
  const guard = new ApiCreditGuard(root, keyEnv, () => NOW);
  assert.deepEqual((await guard.credits()).map(({ provider, status, ready, enabled, reason }) => ({ provider, status, ready, enabled, reason })),
    ["openai", "claude"].map(provider => ({ provider, status: "unknown", ready: true, enabled: true, reason: "no-observation" })));
  assert.equal(await reserveKey(guard, "openai", .01), keyEnv.OPENAI_API_KEY);
  await writeSnapshot(root, { openai: snapshot({ observedAt: iso(NOW - 7 * 24 * 3600_000) }),
    claude: snapshot({ observedAt: iso(NOW - (8 * 24 + 1) * 3600_000) }) });
  const weeklyCheck = await guard.credits();
  assert.equal(weeklyCheck[0].status, "estimated");
  assert.equal(weeklyCheck[1].status, "unknown");
  assert.equal(weeklyCheck[1].observedRemainingUsd, undefined);
  assert.equal(weeklyCheck[1].reason, "stale-observation");
  assert.equal(weeklyCheck[1].enabled, true);
  assert.equal(weeklyCheck[1].totalUsd, undefined, "a stale balance is not shown as current");
  assert.equal(await reserveKey(guard, "claude", .01), keyEnv.ANTHROPIC_API_KEY);
  await writeSnapshot(root, { openai: snapshot({ expiresAt: iso(NOW) }),
    claude: snapshot({ observedAt: iso(NOW - (8 * 24 + 1) * 3600_000) }) });
  const expired = await guard.credits();
  assert.ok(expired.every(item => item.status === "unknown" && item.enabled));
  assert.ok(expired.every(item => item.observedRemainingUsd === undefined));
  assert.deepEqual(expired.map(item => item.reason), ["credit-expired", "stale-observation"]);
  assert.equal(await reserveKey(guard, "openai", .01), keyEnv.OPENAI_API_KEY);
  await writeFile(path.join(root, snapshotName), "{");
  assert.ok((await guard.credits()).every(item => item.status === "unknown" && item.enabled));
  assert.equal(await reserveKey(guard, "openai", .01), keyEnv.OPENAI_API_KEY);
}));
test("the official key alone turns transcription on; exclusivity does not gate", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot(), claude: snapshot({ exclusiveSpend: false }) });
  const legacyOff = new ApiCreditGuard(root, { ...keyEnv, REELS_MEETING_API_ENABLED: "0" }, () => NOW);
  assert.ok((await legacyOff.credits()).every(item => item.status === "snapshot" && item.enabled), "the retired launch switch is ignored");
  const on = new ApiCreditGuard(root, keyEnv, () => NOW);
  assert.deepEqual((await on.credits()).map(c => c.enabled), [true, true]);
  assert.deepEqual((await on.credits()).map(c => c.reason), [undefined, undefined]);
  assert.ok(await reserveKey(on, "claude", .01));
  const wrongOrg = new ApiCreditGuard(root, { ...keyEnv, OPENAI_BASE_URL: "https://example.invalid/v1" }, () => NOW);
  assert.equal(await reserveKey(wrongOrg, "openai", .01), undefined);
}));
test("reservations are recorded for the estimate but no balance, floor or broken ledger stops a call", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot() });
  const guard = new ApiCreditGuard(root, keyEnv, () => NOW);
  const outcomes = await Promise.all([reserveKey(guard, "openai", .6), reserveKey(guard, "openai", .6)]);
  assert.deepEqual(outcomes, [keyEnv.OPENAI_API_KEY, keyEnv.OPENAI_API_KEY]);
  const [credit] = await guard.credits();
  assert.equal(credit.observedRemainingUsd, 11);
  assert.equal(credit.remainingUsd, 9.8);
  assert.equal(credit.status, "estimated");
  assert.doesNotMatch(await readFile(path.join(root, journalName), "utf8"), /sk-proj|sk-ant/);
  assert.equal(await reserveKey(guard, "openai", 50), keyEnv.OPENAI_API_KEY, "past the local estimate still goes out");
  assert.equal((await guard.credits())[0].remainingUsd, 0);
  await writeFile(path.join(root, journalName), "partial\n");
  const broken = (await guard.credits())[0];
  assert.equal(broken.observedRemainingUsd, undefined);
  assert.deepEqual([broken.status, broken.reason, broken.enabled], ["unknown", "invalid-ledger", true]);
  assert.equal(await reserveKey(guard, "openai", .01), keyEnv.OPENAI_API_KEY);
}));
test("credential references require private non-symlink dotenv and reject proxy/OAuth keys", async () => fixture(async root => {
  const file = path.join(root, "private.env");
  const alias = path.join(root, "symlink.env");
  const env = (ref: string) => ({ REELS_MEETING_CREDENTIALS_FILE: ref });
  await writeFile(file, `OPENAI_API_KEY=${keyEnv.OPENAI_API_KEY}\nANTHROPIC_API_KEY=${keyEnv.ANTHROPIC_API_KEY}\n`,
    { mode: 0o600 });
  assert.equal(await officialApiKey("openai", env(file)), keyEnv.OPENAI_API_KEY);
  assert.equal(await officialApiKey("claude", env(file)), keyEnv.ANTHROPIC_API_KEY);
  const claudeConsoleKey = `sk-ant-${"a".repeat(99)}`;
  assert.equal(await officialApiKey("claude", { ANTHROPIC_API_KEY: claudeConsoleKey }), claudeConsoleKey);
  const claudeAdminKey = `sk-ant-admin01-${"a".repeat(91)}`;
  assert.equal(await officialApiKey("claude", { ANTHROPIC_API_KEY: claudeAdminKey }), undefined);
  await symlink(file, alias);
  assert.equal(await officialApiKey("openai", env(alias)), undefined);
  assert.equal(await officialApiKey("openai", env("private.env")), undefined);
  await chmod(file, 0o644);
  assert.equal(await officialApiKey("openai", env(file)), undefined);
  assert.equal(await officialApiKey("openai", { ...keyEnv, OPENAI_BASE_URL: "https://compatible.invalid/v1" }), undefined);
  assert.equal(await officialApiKey("claude", { ...keyEnv, ANTHROPIC_API_KEY: "sk-ant-oat01-test" }), undefined);
}));
test("recordObservation stores a console reading for one provider and renews the balance", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot({ observedAt: iso(NOW - 9 * 24 * 3600_000) }), claude: snapshot() });
  const guard = new ApiCreditGuard(root, keyEnv, () => NOW);
  assert.equal((await guard.credits())[0].reason, "stale-observation");
  const credits = await guard.recordObservation({ provider: "openai", totalUsd: 100, remainingUsd: 42.5,
    expiresAt: iso(NOW + 5 * 24 * 3600_000), exclusiveSpend: true });
  assert.equal(credits[0].status, "snapshot");
  assert.equal(credits[0].remainingUsd, 42.5);
  assert.equal(credits[0].observedAt, iso(NOW));
  assert.equal(credits[0].enabled, true);
  const saved = JSON.parse(await readFile(path.join(root, snapshotName), "utf8"));
  assert.deepEqual(saved.claude, snapshot(), "the other provider is untouched");
  assert.equal((await stat(path.join(root, snapshotName))).mode & 0o777, 0o600);
}));
test("a new console reading resets earlier spend and clears the inferred grant marker", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot({ inferredGrant: true }), claude: snapshot({ inferredGrant: "true" }) });
  let now = NOW;
  const guard = new ApiCreditGuard(root, keyEnv, () => now);
  await reserveKey(guard, "openai", 1);
  const [openai, claude] = await guard.credits();
  assert.equal(openai.inferredGrant, true);
  assert.equal(claude.inferredGrant, undefined);
  now += 1000;
  const [current] = await guard.recordObservation({ provider: "openai", totalUsd: 100, remainingUsd: 0,
    expiresAt: iso(now + 60_000), exclusiveSpend: false });
  assert.equal(current.inferredGrant, undefined);
  assert.equal(current.observedRemainingUsd, 0);
  assert.equal(current.status, "snapshot");
}));

test("recordObservation rejects bad input", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot({ remainingUsd: 50 }) });
  const guard = new ApiCreditGuard(root, keyEnv, () => NOW);
  const good = { provider: "openai" as const, totalUsd: 100, remainingUsd: 40, expiresAt: iso(NOW + 86_400_000), exclusiveSpend: true };
  await assert.rejects(guard.recordObservation({ ...good, remainingUsd: 101 }), /남은 잔액/);
  await assert.rejects(guard.recordObservation({ ...good, totalUsd: 0 }), /총 크레딧/);
  await assert.rejects(guard.recordObservation({ ...good, expiresAt: iso(NOW - 1) }), /만료 시각/);
  const saved = JSON.parse(await readFile(path.join(root, snapshotName), "utf8"));
  assert.equal(saved.openai.remainingUsd, 50, "a rejected entry leaves the stored reading alone");
}));
test("recordObservation stores the reading while recent reservations are unsettled and returns them as a warning", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot({ remainingUsd: 50 }), claude: snapshot() });
  let now = NOW;
  const guard = new ApiCreditGuard(root, keyEnv, () => now);
  const good = { provider: "openai" as const, totalUsd: 100, remainingUsd: 40, expiresAt: iso(NOW + 86_400_000), exclusiveSpend: true };
  const settled = await guard.reserveLease("openai", .5, "meeting-notes");
  assert.ok(settled && await guard.settle("openai", settled.id, .1));
  assert.ok(await reserveKey(guard, "openai", .5));
  assert.ok(await reserveKey(guard, "openai", .5, "blog-outreach"));
  assert.ok(await reserveKey(guard, "claude", .5), "another provider's reservation is not counted");
  now = NOW + 60_000;
  const stored = await guard.recordObservation(good);
  assert.equal(stored[0].remainingUsd, 40, "the console reading is saved despite unsettled calls");
  assert.equal(stored[0].observedAt, iso(now));
  assert.equal(stored[0].unsettledCalls, 2, "only this provider's recent unsettled reservations");
  assert.equal(stored[1].unsettledCalls, undefined);
  assert.equal((await guard.credits())[0].unsettledCalls, undefined, "the warning belongs to the entry just recorded");
  const saved = JSON.parse(await readFile(path.join(root, snapshotName), "utf8"));
  assert.equal(saved.openai.remainingUsd, 40);
  assert.equal(saved.openai.unsettledCalls, undefined, "the warning is not written to the observation file");
  now = NOW + 16 * 60_000;
  assert.equal((await guard.recordObservation(good))[0].unsettledCalls, undefined, "older reservations are past the in-flight window");
}));

test("features plug into one credit: each switch gates its own reservations and spend is shown per feature", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot(), claude: snapshot() });
  const env = { ...keyEnv, REELS_SUGGEST_API: "claude" };
  const guard = new ApiCreditGuard(root, env, () => NOW);
  const [openai, claude] = await guard.credits();
  assert.equal(openai.ready, true);
  assert.equal(openai.enabled, true, "transcription needs only the key");
  assert.equal(openai.reason, undefined);
  assert.deepEqual(openai.features.map(f => [f.id, f.on, f.callable]), [
    ["meeting-notes", true, true], ["episode-transcript", true, true],
    ["inline-suggest", false, false], ["blog-outreach", null, true],
  ]);
  assert.equal(claude.enabled, true);
  assert.deepEqual(claude.features.map(f => f.id), ["meeting-notes", "inline-suggest", "blog-outreach"], "OpenAI-only features are not listed");
  assert.equal(await reserveKey(guard, "openai", .1, "inline-suggest"), undefined);
  assert.equal(await reserveKey(guard, "claude", .1, "episode-transcript"), undefined, "a feature never spends a provider it does not use");
  assert.equal(await guard.reserveLease("openai", .1, "not-a-feature" as ApiCreditFeatureId), undefined);
  assert.equal(await reserveKey(guard, "openai", .25, "blog-outreach"), keyEnv.OPENAI_API_KEY, "the CLI checked its own switch");
  const lease = await guard.reserveLease("claude", .5, "inline-suggest");
  assert.ok(lease);
  assert.equal(await guard.settle("claude", lease.id, .2), true);
  const after = await guard.credits();
  assert.deepEqual(after[0].features.map(f => f.spentUsd), [0, 0, 0, .25]);
  assert.deepEqual(after[1].features.map(f => f.spentUsd), [0, .2, 0]);
  const lines = (await readFile(path.join(root, journalName), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(lines.filter(l => l.type === "reserve").map(l => l.feature), ["blog-outreach", "inline-suggest"]);
}));
test("ledger lines written before features existed still count toward the balance", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot() });
  await writeFile(path.join(root, journalName), JSON.stringify({ type: "reserve", id: "old", provider: "openai", microUsd: 500_000, at: NOW }) + "\n", { mode: 0o600 });
  const [openai] = await new ApiCreditGuard(root, keyEnv, () => NOW).credits();
  assert.equal(openai.remainingUsd, 10.5);
  assert.ok(openai.features.every(f => f.spentUsd === 0));
}));
test("REELS_API_CREDENTIALS_FILE names the shared key file ahead of the older meeting name", async () => fixture(async root => {
  const file = path.join(root, "keys.env");
  await writeFile(file, `OPENAI_API_KEY=${keyEnv.OPENAI_API_KEY}\n`, { mode: 0o600 });
  assert.equal(await officialApiKey("openai", { REELS_API_CREDENTIALS_FILE: file, REELS_MEETING_CREDENTIALS_FILE: path.join(root, "none.env") }), keyEnv.OPENAI_API_KEY);
  assert.equal(await officialApiKey("openai", { REELS_MEETING_CREDENTIALS_FILE: file }), keyEnv.OPENAI_API_KEY);
}));
test("a key saved in the settings is what the guard leases, from the next call on", async () => fixture(async root => {
  const guard = new ApiCreditGuard(root, { REELS_API_CREDENTIALS_FILE: "" }, () => NOW);
  assert.equal((await guard.credits())[0].reason, "no-key");
  assert.equal(await reserveKey(guard, "openai", .01), undefined);
  const key = "sk-proj-" + "a".repeat(40);
  assert.ok((await guard.keys.save("openai", key)).ok);
  assert.equal((await guard.credits())[0].enabled, true);
  assert.equal(await reserveKey(guard, "openai", .01), key);
  assert.ok(!JSON.stringify(await guard.credits()).includes("aaaa"), "the credit list shows no part of the key");
  assert.ok((await guard.keys.remove("openai")).ok);
  assert.equal(await reserveKey(guard, "openai", .01), undefined);
}));
