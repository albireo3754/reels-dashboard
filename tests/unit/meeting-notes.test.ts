import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { ApiCreditGuard } from "../../src/backend/credit/api-credit";
import { MeetingNotes } from "../../src/backend/transcription/meeting-notes";
import type { ApiCredit, ApiCreditFeatureId, CreditProvider } from "../../src/domain/credit/api-credit";

const NOW = Date.parse("2026-11-22T10:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const keyEnv = { OPENAI_API_KEY: "sk-proj-fake-test", ANTHROPIC_API_KEY: "sk-ant-api03-fake-test" };
const snapshotName = "meeting-credit-observations.json";
async function fixture<T>(fn: (root: string) => Promise<T>) {
  const root = await mkdtemp(path.join(os.tmpdir(), "meeting-test-"));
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
function fakeSharedCredit(fake: {
  credits?: () => Promise<ApiCredit[]>;
  reserve: (provider: CreditProvider, usd: number, feature: ApiCreditFeatureId) => Promise<string | undefined>;
}) {
  return {
    credits: fake.credits ?? (async () => []),
    reserveLease: async (provider: CreditProvider, usd: number, feature: ApiCreditFeatureId) => {
      const key = await fake.reserve(provider, usd, feature);
      return key ? { key, id: "test" } : undefined;
    },
  };
}

const textInput = { context: "기획 회의", transcript: "지민은 문서를 월요일에 맡았다.", allowCodexSession: false };
const makeCredit = (provider: CreditProvider, enabled: boolean, feature: ApiCreditFeatureId = "meeting-notes"): ApiCredit => ({
  provider, enabled, ready: enabled, status: enabled ? "snapshot" : "unknown",
  features: [{ id: feature, label: "", switchName: "", on: true, callable: enabled, spentUsd: 0 }],
});
test("context-only text requests use OpenAI before Claude, no tools or redirects", async () => {
  const calls: string[] = [];
  const meeting = new MeetingNotes(fakeSharedCredit({
    credits: async () => [], reserve: async provider => { calls.push(provider); return keyEnv.OPENAI_API_KEY; },
  }), { fetch: async (url, options) => {
    calls.push(String(url));
    assert.equal(options?.redirect, "error");
    const request = JSON.parse(String(options?.body));
    assert.equal(request.store, false);
    assert.equal(request.tools, undefined);
    assert.deepEqual(JSON.parse(request.input), { context: textInput.context, transcript: textInput.transcript });
    return Response.json({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "회의록" }] }] });
  } });
  assert.deepEqual(await meeting.summarize(textInput), { provider: "openai", text: "회의록" });
  assert.deepEqual(calls, ["openai", "https://api.openai.com/v1/responses"]);
});
test("Claude text is second; a disabled API does not run and session fallback is opt-in", async () => {
  const calls: string[] = [];
  const meeting = new MeetingNotes(fakeSharedCredit({
    credits: async () => [], reserve: async provider => {
      calls.push(provider);
      return provider === "claude" ? keyEnv.ANTHROPIC_API_KEY : undefined;
    },
  }), { fetch: async (url, options) => {
    assert.equal(String(url), "https://api.anthropic.com/v1/messages");
    const request = JSON.parse(String(options?.body));
    assert.equal(request.tools, undefined);
    assert.deepEqual(JSON.parse(request.messages[0].content), { context: textInput.context, transcript: textInput.transcript });
    return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "요약" }] });
  } });
  assert.equal((await meeting.summarize(textInput)).provider, "claude");
  assert.deepEqual(calls, ["openai", "claude"]);
  const disabled = new MeetingNotes(fakeSharedCredit({
    credits: async () => [], reserve: async () => undefined,
  }), { fetch: async () => assert.fail("disabled API called"), session: async () => "세션 답변" });
  await assert.rejects(disabled.summarize(textInput), /사용 가능한 API/);
  assert.deepEqual(await disabled.summarize({ ...textInput, allowCodexSession: true }), { provider: "codex-session", text: "세션 답변" });
});
test("raw audio is sent only to OpenAI after the duration-based reservation", async () => {
  const openai = new MeetingNotes(fakeSharedCredit({
    credits: async () => [makeCredit("openai", true)],
    reserve: async (provider, amount) => {
      assert.equal(provider, "openai");
      assert.equal(amount, .012);
      return keyEnv.OPENAI_API_KEY;
    },
  }), {
    audio: async () => ({ bytes: new ArrayBuffer(32), seconds: 61 }),
    fetch: async (endpoint, options) => {
      assert.equal(String(endpoint), "https://api.openai.com/v1/audio/transcriptions");
      const form = options?.body as FormData;
      assert.equal(form.get("model"), "gpt-transcribe");
      assert.equal(form.get("response_format"), "json");
      assert.equal(form.get("prompt"), "테스트 주제");
      assert.equal((form.get("file") as File).name, "meeting.m4a");
      return Response.json({ text: "전사", languages: [{ code: "ko" }], usage: { type: "duration", seconds: 61 } });
    },
  });
  assert.deepEqual(await openai.transcribe("/local/audio.mp3", "테스트 주제"), { provider: "openai", text: "전사" });
  const order: string[] = [];
  const refusedLease = new MeetingNotes(fakeSharedCredit({
    credits: async () => { order.push("credits"); return [makeCredit("claude", true)]; },
    reserve: async () => { order.push("reserve"); return undefined; },
  }), {
    audio: async () => { order.push("audio"); return { bytes: new ArrayBuffer(32), seconds: 61 }; },
    fetch: async () => assert.fail("must not send audio"),
  });
  await assert.rejects(refusedLease.transcribe("/local/audio.mp3", ""), error => {
    assert.match((error as Error).message, /호출할 수 없어요/);
    assert.doesNotMatch((error as Error).message, /10%|크레딧이/, "no balance wording: the balance never stops a call");
    return true;
  });
  assert.deepEqual(order, ["audio", "reserve", "credits"], "the credit list is read only to explain a refused lease");
});
test("no speech is an empty result, and a refusal names its status and code", async () => {
  const make = (respond: () => Response) => new MeetingNotes(fakeSharedCredit({ reserve: async () => keyEnv.OPENAI_API_KEY }), {
    audio: async () => ({ bytes: new ArrayBuffer(32), seconds: 30 }),
    fetch: async () => respond(),
  });
  assert.deepEqual(await make(() => Response.json({ text: "  " })).transcribe("/local/noise.mov", ""),
    { provider: "openai", text: "", empty: true });
  await assert.rejects(
    make(() => Response.json({ error: { code: "insufficient_quota", message: "sk-proj-must-not-leak" } }, { status: 429 }))
      .transcribe("/local/a.m4a", ""),
    error => {
      assert.match((error as Error).message, /거절했어요\(HTTP 429 insufficient_quota\)/);
      assert.doesNotMatch((error as Error).message, /sk-proj/);
      return true;
    });
  await assert.rejects(make(() => { throw new Error("network"); }).transcribe("/local/a.m4a", ""), /완료하지 못했어요/);
  await assert.rejects(make(() => Response.json({})).transcribe("/local/a.m4a", ""), /완료하지 못했어요/);
});
test("a lease is not withheld by a credit list that says the feature is off", async () => {
  const sent: string[] = [];
  const meeting = new MeetingNotes(fakeSharedCredit({
    credits: async () => [makeCredit("openai", false)],
    reserve: async () => keyEnv.OPENAI_API_KEY,
  }), {
    audio: async () => ({ bytes: new ArrayBuffer(32), seconds: 30 }),
    fetch: async url => { sent.push(String(url)); return Response.json({ text: "전사" }); },
  });
  assert.equal((await meeting.transcribe("/local/a.m4a", "")).text, "전사");
  assert.deepEqual(sent, ["https://api.openai.com/v1/audio/transcriptions"]);
});

test("synthetic WAV converts to an anonymous audio upload against a local mock", async t => fixture(async root => {
  const run = promisify(execFile);
  try { await run("/opt/homebrew/bin/ffmpeg", ["-version"]); } catch { return t.skip("Homebrew FFmpeg unavailable"); }
  const wav = path.join(root, "private-file-name.wav");
  await run("/opt/homebrew/bin/ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=400:duration=1",
    "-metadata", "title=private-tag", wav]);
  const service = new MeetingNotes(fakeSharedCredit({
    credits: async () => [makeCredit("openai", true)], reserve: async () => keyEnv.OPENAI_API_KEY,
  }), { fetch: async (_, options) => {
    const file = (options?.body as FormData).get("file") as File;
    const bytes = Buffer.from(await file.arrayBuffer());
    assert.ok(bytes.length > 1_000);
    assert.equal(file.name, "meeting.m4a");
    assert.equal(bytes.includes("private-tag"), false);
    assert.equal(bytes.includes("private-file-name"), false);
    return Response.json({ text: "mock" });
  } });
  assert.equal((await service.transcribe(wav, "")).text, "mock");
}));

test("settlements replace conservative reservations with actual usage while keeping failed reservations", async () => fixture(async root => {
  await writeSnapshot(root, { openai: snapshot({ remainingUsd: 12 }), claude: snapshot({ remainingUsd: 12 }) });
  const guard = new ApiCreditGuard(root, keyEnv, () => NOW);
  const service = new MeetingNotes(guard, {
    audio: async () => ({ bytes: new ArrayBuffer(32), seconds: 61 }),
    fetch: async url => {
      if (String(url).includes("transcriptions")) {
        return Response.json({ text: "전사", usage: { type: "duration", seconds: 61 } });
      }
      return Response.json({
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: "요약" }] }],
        usage: { input_tokens: 1_000, output_tokens: 500 },
      });
    },
  });
  const transcriptionUsd = (61 / 60) * 0.0045;
  const summaryUsd = (1_000 * 0.4 + 500 * 1.6) / 1_000_000;
  const remainingAfter = (spentUsd: number) => Number((12 - spentUsd).toFixed(6));
  await service.transcribe("/local/audio.mp3", "");
  assert.equal((await guard.credits())[0].remainingUsd, remainingAfter(transcriptionUsd));
  await service.summarize(textInput);
  assert.equal((await guard.credits())[0].remainingUsd, remainingAfter(transcriptionUsd + summaryUsd));
  const failing = new MeetingNotes(guard, { fetch: async () => new Response("err", { status: 500 }) });
  await assert.rejects(failing.summarize(textInput), /사용 가능한 API/);
  const [openaiAfterFailure, claudeAfterFailure] = await guard.credits();
  assert.ok((openaiAfterFailure.remainingUsd ?? 12) < remainingAfter(transcriptionUsd + summaryUsd), "a failed request is not refunded");
  assert.ok((claudeAfterFailure.remainingUsd ?? 12) < 12, "a failed request is not refunded");
}));
test("the episode card transcribes as its own feature on the shared credit", async () => {
  const seen: string[] = [];
  const keyForEpisodeOnly = (feature: ApiCreditFeatureId) => feature === "episode-transcript" ? keyEnv.OPENAI_API_KEY : undefined;
  const episode = new MeetingNotes(fakeSharedCredit({
    credits: async () => [makeCredit("openai", true, "episode-transcript")],
    reserve: async (_provider, _usd, feature) => { seen.push(feature); return keyForEpisodeOnly(feature); },
  }), { audio: async () => ({ bytes: new ArrayBuffer(32), seconds: 30 }), fetch: async () => Response.json({ text: "회차" }) });
  assert.equal((await episode.transcribe("/local/a.mov", "", "episode-transcript")).text, "회차");
  await assert.rejects(episode.transcribe("/local/a.mov", ""), /호출할 수 없어요/, "each feature takes its own lease");
  assert.deepEqual(seen, ["episode-transcript", "meeting-notes"]);
});
test("a missing key points to the settings, and only HTTP 401 is blamed on the key", async () => {
  const audio = async () => ({ bytes: new ArrayBuffer(32), seconds: 30 });
  const refusing = (status: number) => new MeetingNotes(fakeSharedCredit({
    reserve: async provider => provider === "openai" ? keyEnv.OPENAI_API_KEY : keyEnv.ANTHROPIC_API_KEY,
  }), { audio, fetch: async () => Response.json({ error: { code: "refused", message: "sk-proj-must-not-leak" } }, { status }) });
  const messageOf = (work: Promise<unknown>) => work.then(() => assert.fail("must reject"), (error: Error) => error.message);
  const noKey = new MeetingNotes(fakeSharedCredit({
    credits: async () => [{ ...makeCredit("openai", false), reason: "no-key" }], reserve: async () => undefined,
  }), { audio });
  const missing = await messageOf(noKey.transcribe("/local/a.m4a", ""));
  assert.match(missing, /설정 → API 키에서 연결/);
  assert.doesNotMatch(missing, /\.config|\.env|OPENAI_API_KEY/);

  const replace = /API 키를 거절했어요\(HTTP 401.*설정 → API 키에서 키를 교체/;
  assert.match(await messageOf(refusing(401).transcribe("/local/a.m4a", "")), replace);
  const summary = await messageOf(refusing(401).summarize(textInput));
  assert.match(summary, replace);
  assert.match(summary, /OpenAI와 Claude가.*전사 원문은 그대로/);
  for (const status of [429, 500]) {
    assert.doesNotMatch(await messageOf(refusing(status).transcribe("/local/a.m4a", "")), /설정|교체/);
    assert.match(await messageOf(refusing(status).summarize(textInput)), /사용 가능한 API 키나 Codex 세션이 없어요/);
  }
  for (const status of [401, 429]) for (const work of [refusing(status).transcribe("/local/a.m4a", ""), refusing(status).summarize(textInput)])
    assert.doesNotMatch(await messageOf(work), /sk-proj|sk-ant/);
});
