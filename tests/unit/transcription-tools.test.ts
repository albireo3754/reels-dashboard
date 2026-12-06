import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgentDispatch, toolDefinitions, annotationsOf } from "../../src/features/agent-tools";
import { AgentSession } from "../../src/entities/agent-session";
import { toolGroupOf, toolGroups } from "../../src/app/cli/tool-groups";
import { MeetingNotes } from "../../src/desktop/meeting-notes";
import type { ApiCredit, ApiCreditFeatureId, CreditProvider } from "../../src/shared/api-credit";

function makeCredits(overrides: Partial<ApiCredit> = {}, featureOverrides: Partial<ApiCredit["features"][number]> = {}): ApiCredit[] {
  return [
    {
      provider: "openai",
      status: "snapshot",
      ready: false,
      enabled: false,
      totalUsd: 100,
      remainingUsd: 99.5,
      exclusiveSpend: false,
      reason: "shared-spend",
      features: [
        {
          id: "meeting-notes",
          label: "전사·회의록",
          switchName: "REELS_MEETING_API_ENABLED=1",
          on: true,
          callable: false,
          spentUsd: 0,
          ...featureOverrides,
        },
        {
          id: "episode-transcript",
          label: "회차 API 전사",
          switchName: "REELS_MEETING_API_ENABLED=1",
          on: true,
          callable: false,
          spentUsd: 0,
          ...featureOverrides,
        },
      ],
      ...overrides,
    },
  ];
}

function fakePorts(transcription: NonNullable<Parameters<typeof createAgentDispatch>[0]["transcription"]>) {
  return {
    editor: {} as any,
    session: new AgentSession(),
    dashboard: async () => ({ projects: [], updatedAt: new Date().toISOString() } as any),
    content: {} as any,
    preview: async () => ({ image: "", manifest: {}, displaySize: { width: 1, height: 1 } }),
    open: () => {},
    photos: async () => ({}),
    transcription,
  };
}

test("transcription tools are registered with metadata, annotations, and CLI group", () => {
  for (const name of ["reels_get_api_credits", "reels_transcribe_audio", "reels_transcribe_episode"] as const) {
    assert.ok(name in toolDefinitions, `${name} should be in toolDefinitions`);
    assert.equal(toolGroupOf[name], "transcription");
  }
  assert.ok("transcription" in toolGroups);
  assert.equal(toolDefinitions.reels_get_api_credits.readOnly, true);
  assert.equal(toolDefinitions.reels_transcribe_audio.readOnly, false);
  assert.equal(toolDefinitions.reels_transcribe_episode.readOnly, false);
  assert.equal(annotationsOf("reels_transcribe_audio").openWorld, true);
  assert.equal(annotationsOf("reels_transcribe_episode").openWorld, true);
  assert.equal(annotationsOf("reels_get_api_credits").openWorld, undefined);
});

test("dispatch routes reels_get_api_credits, reels_transcribe_audio, and reels_transcribe_episode", async () => {
  const calls: Array<{ method: string; input?: unknown }> = [];
  const sampleCredits = makeCredits({ ready: true, enabled: true, exclusiveSpend: true, reason: undefined }, { callable: true });
  const dispatch = createAgentDispatch(
    fakePorts({
      credits: async () => {
        calls.push({ method: "credits" });
        return sampleCredits;
      },
      transcribeAudio: async (input) => {
        calls.push({ method: "transcribeAudio", input });
        return { provider: "openai", text: "안녕하세요 테스트입니다.", outputPath: input.outputPath };
      },
      transcribeEpisode: async (input) => {
        calls.push({ method: "transcribeEpisode", input });
        return {
          projectId: input.projectId,
          sourcePath: input.sourcePath ?? "/tmp/EP05/source/raw.mov",
          directory: "/tmp/EP05/work",
          reused: false,
          files: ["/tmp/EP05/work/transcript.json", "/tmp/EP05/work/words.json", "/tmp/EP05/work/transcript.md"],
          api: {
            status: "added",
            directory: "/tmp/EP05/work",
            files: ["/tmp/EP05/work/transcript.api.json", "/tmp/EP05/work/transcript.api.md"],
          },
        };
      },
    }),
  );

  const creditsResult = await dispatch("reels_get_api_credits", {});
  assert.deepEqual(creditsResult, { credits: sampleCredits });

  const audioResult = await dispatch("reels_transcribe_audio", {
    filePath: "/tmp/sample.m4a",
    context: "후라이윤",
    feature: "meeting-notes",
    outputPath: "/tmp/out.txt",
  });
  assert.deepEqual(audioResult, {
    provider: "openai",
    text: "안녕하세요 테스트입니다.",
    outputPath: "/tmp/out.txt",
  });

  const epResult = (await dispatch("reels_transcribe_episode", {
    projectId: "content:firyoon-ep05",
    sourcePath: "/tmp/EP05/source/raw.mov",
  })) as { projectId: string; api: { status: string } };
  assert.equal(epResult.projectId, "content:firyoon-ep05");
  assert.equal(epResult.api.status, "added");

  await assert.rejects(
    dispatch("reels_transcribe_audio", { filePath: "relative/path.m4a" }),
    /starts_with/,
  );
  assert.equal(calls.length, 3);
});

test("MeetingNotes.transcribe explains why OpenAI credit is blocked", async () => {
  const mk = (credits: ApiCredit[]) =>
    new MeetingNotes(
      {
        credits: async () => credits,
        reserveLease: async (_p: CreditProvider, _u: number, _f: ApiCreditFeatureId) => {
          assert.fail("must not reserve when credit is unavailable");
        },
      },
      {
        audio: async () => assert.fail("must not read audio"),
        fetch: async () => assert.fail("must not call network"),
      },
    );

  await assert.rejects(
    mk(makeCredits({ reason: "switch-off" }, { on: false, callable: false })).transcribe("/tmp/a.m4a", ""),
    /REELS_MEETING_API_ENABLED=1/,
  );
  await assert.rejects(
    mk(makeCredits({ reason: "shared-spend", exclusiveSpend: false }, { on: true, callable: false })).transcribe("/tmp/a.m4a", ""),
    /exclusiveSpend/,
  );
  await assert.rejects(
    mk(makeCredits({ reason: "no-key" }, { on: true, callable: false })).transcribe("/tmp/a.m4a", ""),
    /sk-proj-/,
  );
});
