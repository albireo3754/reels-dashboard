import { test, expect } from "@playwright/test";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { cleanProfile, closeApp, launchApp, makeProfile } from "./helpers";

// Neither the MLX worker nor OpenAI is called: `REELS_EPISODE_STT_FIXTURE` supplies the three
// Whisper result files and `REELS_EPISODE_API_FIXTURE` the text OpenAI would return, so the
// card flow below is the product's own IPC, alignment and file linking.
const words = [
  { word: " 안녕하세요", start: 0, end: 0.8, p: 0.9 },
  { word: " 후라이윤입니다", start: 0.8, end: 1.7, p: 0.9 },
  { word: " 오늘은", start: 2.2, end: 2.6, p: 0.9 },
  { word: " 공군을", start: 2.6, end: 3.2, p: 0.9 },
  { word: " 나왔거든요", start: 3.2, end: 4.1, p: 0.9 },
];

async function episodeProfile() {
  const profile = await realpath(await makeProfile());
  const episode = path.join(profile, "EP07");
  const source = path.join(episode, "source", "sample.mov");
  const work = path.join(episode, "work");
  const stt = path.join(profile, "qa-stt");
  await mkdir(path.dirname(source), { recursive: true });
  await mkdir(work, { recursive: true });
  await mkdir(stt, { recursive: true });
  // Synthetic footage: the transcription fixture never reads the file, only its path.
  await writeFile(source, "synthetic footage");
  await writeFile(path.join(stt, "words.json"), JSON.stringify(words));
  await writeFile(path.join(stt, "transcript.json"), JSON.stringify({
    text: " 안녕하세요 후라이윤입니다 오늘은 공군을 나왔거든요",
    segments: [{ text: " 안녕하세요 후라이윤입니다", start: 0, end: 1.7, words: words.slice(0, 2) },
      { text: " 오늘은 공군을 나왔거든요", start: 2.2, end: 4.1, words: words.slice(2) }],
  }));
  await writeFile(path.join(stt, "transcript.md"),
    "# 원본 시간대별 대본\n\n자동 전사 · 사람 확인 전\n\n[0:00:00] 안녕하세요 후라이윤입니다\n[0:00:02] 오늘은 공군을 나왔거든요\n");
  await writeFile(path.join(profile, "dashboard.json"), JSON.stringify({
    schemaVersion: 1, updatedAt: new Date().toISOString(),
    projects: [{ id: "episode-api", title: "후라이윤 EP07 테스트", stage: "editing", nextAction: "촬영 원본 전사",
      date: "2026-11-29", shared: false, publicURL: "",
      resources: [{ role: "footage", path: source, label: "촬영 원본" }] }],
  }));
  return { profile, source, work, stt };
}

const env = (setup: Awaited<ReturnType<typeof episodeProfile>>, api?: string) => ({
  REELS_EPISODE_STT_FIXTURE: setup.stt,
  REELS_EPISODE_API_FIXTURE: api,
  REELS_MEETING_API_ENABLED: "0",
  OPENAI_API_KEY: undefined,
  ANTHROPIC_API_KEY: undefined,
  REELS_MEETING_CREDENTIALS_FILE: path.join(setup.profile, "no-credentials.env"),
});

test.skip(process.platform !== "darwin", "원본 전사 카드는 Mac 앱에서만 등록된다");

test("카드 원본 전사가 OpenAI mock 문장을 Whisper 시각에 붙이고, 다시 누르면 API를 다시 부르지 않는다", async () => {
  test.setTimeout(180_000);
  const setup = await episodeProfile();
  const apiText = path.join(setup.profile, "qa-openai.txt");
  await writeFile(apiText, "안녕하세요, 후라이윤입니다. 오늘은 공구를 나갔거든요.\n");
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    app = await launchApp(setup.profile, false, env(setup, apiText));
    const page = await app.firstWindow();
    const card = page.locator(".project-card").filter({ hasText: "후라이윤 EP07 테스트" });
    await card.getByRole("button", { name: "원본 전사", exact: true }).click();
    await expect(card.getByRole("status")).toContainText("OpenAI 전사 문장을 단어 시각에 맞춰 붙였어요", { timeout: 120_000 });

    // transcript.api.json and .md are linked to the same card, next to the Whisper files.
    const saved = JSON.parse(await readFile(path.join(setup.profile, "dashboard.json"), "utf8"));
    const resources: { label: string; path: string; role: string }[] = saved.projects[0].resources;
    const resource = (name: string) => resources.find(r => r.label === "sample.mov · " + name);
    for (const name of ["transcript.json", "words.json", "transcript.md", "transcript.api.json", "transcript.api.md"])
      expect(resource(name)?.path).toBe(path.join(setup.work, name));
    expect(resource("transcript.api.json")?.role).toBe("document");
    expect((await stat(path.join(setup.work, "transcript.api.json"))).size).toBeGreaterThan(0);
    expect((await stat(path.join(setup.work, "transcript.api.md"))).size).toBeGreaterThan(0);

    // The API wording is kept and timed with the Whisper words.
    const savedApi = JSON.parse(await readFile(path.join(setup.work, "transcript.api.json"), "utf8"));
    expect(savedApi.provider).toBe("openai");
    expect(savedApi.model).toBe("gpt-transcribe");
    expect(savedApi.timing).toBe("local-whisper-words");
    const aligned: { word: string; start: number; end: number; match: number }[] = savedApi.words;
    const at = (word: string) => aligned.find(w => w.word === word)!;
    expect(at("안녕하세요,").start).toBe(0);
    expect(at("후라이윤입니다.").start).toBeGreaterThanOrEqual(0.8);
    expect(at("후라이윤입니다.").end).toBeLessThanOrEqual(1.7);
    expect(at("공구를").start).toBeGreaterThanOrEqual(2.6);
    expect(at("공구를").start).toBeLessThan(3.2);
    expect(at("공구를").match).toBeLessThan(1);
    for (let i = 1; i < aligned.length; i++) expect(aligned[i].start).toBeGreaterThanOrEqual(aligned[i - 1].start);
    const markdown = await readFile(path.join(setup.work, "transcript.api.md"), "utf8");
    expect(markdown).toContain("[0:00:00] 안녕하세요, 후라이윤입니다.");
    expect(markdown).toContain("[0:00:02] 오늘은 공구를 나갔거든요.");

    // A second press reuses both transcripts and never calls OpenAI again.
    await card.getByRole("button", { name: "원본 전사", exact: true }).click();
    await expect(card.getByRole("status")).toContainText("기존 OpenAI 전사도 연결했어요", { timeout: 60_000 });
    const again = JSON.parse(await readFile(path.join(setup.work, "transcript.api.json"), "utf8"));
    expect(again.createdAt).toBe(savedApi.createdAt);
    expect((await readFile(apiText + ".calls", "utf8")).trim().split("\n")).toHaveLength(1);
  } finally {
    await closeApp(app);
    await cleanProfile(setup.profile);
  }
});

test("크레딧이 꺼져 있으면 건너뛴 이유를 카드에 표시하고 Whisper 결과는 그대로 연결한다", async () => {
  test.setTimeout(180_000);
  const setup = await episodeProfile();
  let app: Awaited<ReturnType<typeof launchApp>> | undefined;
  try {
    app = await launchApp(setup.profile, false, env(setup));
    const page = await app.firstWindow();
    const card = page.locator(".project-card").filter({ hasText: "후라이윤 EP07 테스트" });
    await card.getByRole("button", { name: "원본 전사", exact: true }).click();
    const status = card.getByRole("status");
    // The reason depends on which step stops first (no balance pre-check since #163): with ffprobe the
    // key/switch lease refuses ("호출할 수 없어요"), without it the length check does. Either way no API call.
    await expect(status).toContainText("OpenAI 전사는 건너뛰었어요", { timeout: 120_000 });

    const saved = JSON.parse(await readFile(path.join(setup.profile, "dashboard.json"), "utf8"));
    const resources: { label: string }[] = saved.projects[0].resources;
    // The footage keeps the card's own label; only the three Whisper files are added.
    expect(resources.map(r => r.label).sort()).toEqual(
      ["sample.mov · transcript.json", "sample.mov · transcript.md", "sample.mov · words.json", "촬영 원본"]);
    for (const name of ["transcript.json", "words.json", "transcript.md"])
      expect((await stat(path.join(setup.work, name))).size).toBeGreaterThan(0);
    await expect(stat(path.join(setup.work, "transcript.api.json"))).rejects.toThrow();
    await expect(stat(path.join(setup.work, "transcript.api.md"))).rejects.toThrow();
  } finally {
    await closeApp(app);
    await cleanProfile(setup.profile);
  }
});
