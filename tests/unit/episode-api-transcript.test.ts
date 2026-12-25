import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { alignApiText, apiTranscriptMarkdown, attachApiTranscript } from "../../src/backend/transcription/episode-api-transcript";

const words = [
  { word: " 안녕하세요", start: 0, end: 0.8 }, { word: " 후라이유입니다", start: 0.8, end: 1.7 },
  { word: " 오늘은", start: 3.6, end: 4.1 }, { word: " 공군을", start: 4.1, end: 4.6 }, { word: " 나왔거든요", start: 4.6, end: 5.3 },
  { word: " 학구", start: 7.0, end: 7.4 }, { word: " 유튜버", start: 7.4, end: 8.0 },
];

test("API 문장을 로컬 단어 시각에 맞춰 붙이고 고친 표기를 유지한다", () => {
  const aligned = alignApiText(words, "안녕하세요, 후라이윤입니다. 오늘은 공구를 나갔거든요. 음, 하꼬 유튜버!");
  assert.deepEqual(aligned.map(w => w.word), ["안녕하세요,", "후라이윤입니다.", "오늘은", "공구를", "나갔거든요.", "음,", "하꼬", "유튜버!"]);
  const at = (w: string) => aligned.find(a => a.word === w)!;
  assert.equal(at("안녕하세요,").start, 0);
  assert.equal(at("안녕하세요,").match, 1);
  assert.ok(at("후라이윤입니다.").start >= 0.8 && at("후라이윤입니다.").end <= 1.7);
  assert.ok(at("오늘은").start >= 3.6 && at("오늘은").start < 4.1);
  assert.ok(at("하꼬").start >= 7.0 && at("하꼬").end <= 7.4 + 1e-9);
  assert.ok(at("하꼬").match < 1);
  // API-only filler falls between its neighbours.
  assert.ok(at("음,").start >= at("나갔거든요.").end - 1e-9 && at("음,").end <= at("하꼬").start + 1e-9);
  assert.equal(at("음,").match, 0);
  for (let i = 1; i < aligned.length; i++) assert.ok(aligned[i].start >= aligned[i - 1].start);
});

test("긴 전사도 띠 정렬로 시각이 앞뒤로 뒤집히지 않는다", () => {
  const long = Array.from({ length: 1500 }, (_, i) => ({ word: ` 단어${i}번`, start: i * 0.5, end: i * 0.5 + 0.4 }));
  const text = long.map((w, i) => (i % 97 === 0 ? "어 " : "") + w.word.trim()).join(" ");
  const aligned = alignApiText(long, text);
  const exact = aligned.filter(a => a.match === 1);
  assert.ok(exact.length >= 1500);
  const w1000 = aligned.find(a => a.word === "단어1000번")!;
  assert.equal(w1000.start, 500);
  for (let i = 1; i < aligned.length; i++) assert.ok(aligned[i].start >= aligned[i - 1].start);
});

test("문장 단위로 시각 대본을 만든다", () => {
  const md = apiTranscriptMarkdown(alignApiText(words, "안녕하세요, 후라이윤입니다. 오늘은 공구를 나갔거든요. 하꼬 유튜버"));
  assert.match(md, /사람 확인 전/);
  assert.match(md, /\n\[0:00:00\] 안녕하세요, 후라이윤입니다\.\n\[0:00:03\] 오늘은 공구를 나갔거든요\.\n\[0:00:07\] 하꼬 유튜버\n$/);
});

test("결과를 버전 폴더에 쓰고 작업 폴더에 연결하며, 다시 실행하면 API를 부르지 않는다", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "episode-api-"));
  try {
    const work = path.join(root, "work"), cache = path.join(work, "원본전사", "key");
    await mkdir(cache, { recursive: true });
    await writeFile(path.join(cache, "words.json"), JSON.stringify(words));
    let calls = 0;
    const transcribe = async (_file: string, context: string) => {
      calls++; assert.match(context, /후라이윤/);
      return { text: "안녕하세요, 후라이윤입니다." };
    };
    const first = await attachApiTranscript({ source: "/x.mov", cache, work, hint: "후라이윤 EP05", transcribe });
    assert.deepEqual(first, { status: "added", directory: work });
    const saved = JSON.parse(await readFile(path.join(work, "transcript.api.json"), "utf8"));
    assert.equal(saved.model, "gpt-transcribe");
    assert.equal(saved.timing, "local-whisper-words");
    assert.equal((await stat(path.join(work, "transcript.api.md"))).ino, (await stat(path.join(cache, "transcript.api.md"))).ino);
    const again = await attachApiTranscript({ source: "/x.mov", cache, work, hint: "후라이윤 EP05", transcribe });
    assert.deepEqual(again, { status: "reused", directory: work });
    assert.equal(calls, 1);

    // A human-edited canonical file is kept; the new version stays in its own folder.
    const cache2 = path.join(work, "원본전사", "key2");
    await mkdir(cache2);
    await writeFile(path.join(cache2, "words.json"), JSON.stringify(words));
    const other = await attachApiTranscript({ source: "/y.mov", cache: cache2, work, hint: "후라이윤", transcribe });
    assert.deepEqual(other, { status: "added", directory: cache2 });
    assert.equal(JSON.parse(await readFile(path.join(work, "transcript.api.json"), "utf8")).createdAt, saved.createdAt);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("크레딧이 꺼져 있으면 Whisper 결과만 두고 이유를 돌려준다", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "episode-api-"));
  try {
    await writeFile(path.join(root, "words.json"), JSON.stringify(words));
    const result = await attachApiTranscript({ source: "/x.mov", cache: root, hint: "", transcribe: async () => {
      throw new Error("OpenAI 전사를 호출할 수 없어요.");
    } });
    assert.deepEqual(result, { status: "skipped", reason: "OpenAI 전사를 호출할 수 없어요." });
    await assert.rejects(stat(path.join(root, "transcript.api.json")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("한쪽 파일만 남은 저장은 다음 실행에서 나머지를 채우고, 그 뒤로는 다시 부르지 않는다", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "episode-api-"));
  try {
    await writeFile(path.join(root, "words.json"), JSON.stringify(words));
    let calls = 0;
    const transcribe = async () => { calls++; return { text: "안녕하세요, 후라이윤입니다." }; };
    assert.deepEqual(await attachApiTranscript({ source: "/x.mov", cache: root, hint: "", transcribe }), { status: "added", directory: root });
    // A failed save left the JSON without its markdown. Before the fix the next run wrote the JSON again
    // (EEXIST) after paying for another API call, and every run after that failed the same way.
    await rm(path.join(root, "transcript.api.md"));
    assert.deepEqual(await attachApiTranscript({ source: "/x.mov", cache: root, hint: "", transcribe }), { status: "added", directory: root });
    assert.match(await readFile(path.join(root, "transcript.api.md"), "utf8"), /사람 확인 전/);
    assert.deepEqual(await attachApiTranscript({ source: "/x.mov", cache: root, hint: "", transcribe }), { status: "reused", directory: root });
    assert.equal(calls, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("단어 시각을 읽지 못하면 API를 부르지 않고 이유를 돌려준다", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "episode-api-"));
  try {
    await writeFile(path.join(root, "words.json"), "{ 깨진 파일");
    let calls = 0;
    const result = await attachApiTranscript({ source: "/x.mov", cache: root, hint: "", transcribe: async () => {
      calls++; return { text: "안녕하세요." };
    } });
    assert.deepEqual(result, { status: "skipped", reason: "Whisper 단어 시각(words.json)을 읽지 못해 OpenAI 전사 없이 멈췄어요. 기존 파일은 보존했어요." });
    assert.equal(calls, 0);
    await assert.rejects(stat(path.join(root, "transcript.api.json")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("말소리가 없는 빈 전사는 실패가 아니라 건너뜀으로 남기고 파일을 만들지 않는다", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "episode-api-"));
  try {
    await writeFile(path.join(root, "words.json"), JSON.stringify(words));
    const result = await attachApiTranscript({ source: "/x.mov", cache: root, hint: "", transcribe: async () => ({ text: "" }) });
    assert.equal(result.status, "skipped");
    assert.match((result as { reason: string }).reason, /말소리가 없어요/);
    await assert.rejects(stat(path.join(root, "transcript.api.json")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("저장이 중간에 실패하면 그 실행이 시작한 파일도 남기지 않는다", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "episode-api-"));
  try {
    await writeFile(path.join(root, "words.json"), JSON.stringify(words));
    // The markdown path is occupied, so its write fails after the JSON was written.
    await mkdir(path.join(root, "transcript.api.md"));
    const result = await attachApiTranscript({ source: "/x.mov", cache: root, hint: "", transcribe: async () => ({ text: "안녕하세요, 후라이윤입니다." }) });
    assert.deepEqual(result, { status: "skipped", reason: "OpenAI 전사 결과를 저장하지 못했어요. 기존 파일은 보존했어요." });
    await assert.rejects(stat(path.join(root, "transcript.api.json")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

const series = (prefix: string, count: number, from: number, step: number) =>
  Array.from({ length: count }, (_, i) => ({ word: ` ${prefix}${i}`, start: from + i * step, end: from + i * step + step * 0.9 }));
const monotonic = (rows: { start: number }[]) => rows.every((row, i) => i === 0 || row.start >= rows[i - 1].start);
const r3 = (n: number) => Math.round(n * 1000) / 1000;

test("한쪽 앞부분에 잡음이 길게 붙어도 첫 문장부터 시각이 맞는다", () => {
  const noise = Array.from({ length: 24 }, (_, i) => ({ word: " 어", start: i * 0.5, end: i * 0.5 + 0.4 }));
  const speech = series("말", 600, 12, 0.4);
  const aligned = alignApiText([...noise, ...speech], speech.map(w => w.word.trim()).join(" "));
  const at = (word: string) => aligned.find(w => w.word === word)!;
  assert.equal(at("말0").start, 12);
  assert.equal(at("말300").start, r3(12 + 300 * 0.4));
  assert.equal(at("말599").start, r3(12 + 599 * 0.4));
  assert.equal(aligned.filter(w => w.match === 1).length, 600);
  assert.ok(monotonic(aligned));
});

test("API에만 있는 문장이 앞에 붙어도 뒤따르는 Whisper 문장의 시각이 유지된다", () => {
  const speech = series("말", 400, 0, 0.6);
  const extra = Array.from({ length: 120 }, (_, i) => `환각${i}`);
  const aligned = alignApiText(speech, [...extra, ...speech.map(w => w.word.trim())].join(" "));
  const at = (word: string) => aligned.find(w => w.word === word)!;
  assert.ok(at("말0").start <= 0.6 + 1e-9);
  assert.equal(at("말399").start, r3(399 * 0.6));
  assert.equal(aligned.filter(w => w.match === 1).length, 400);
  // The API-only opening stays inside the timeline instead of piling onto the last word.
  assert.ok(at("환각119").end <= at("말1").start + 1e-9);
  assert.ok(monotonic(aligned));
});

test("한쪽이 수십 초를 빠뜨리면 남은 문장의 시각은 그대로 두고 빠진 구간만 사이에 펼친다", () => {
  const before = series("앞", 300, 0, 0.2);
  const after = series("뒤", 300, 100, 0.2);
  const gap = Array.from({ length: 120 }, (_, i) => `중간${i}`);
  const aligned = alignApiText([...before, ...after], [...before.map(w => w.word.trim()), ...gap, ...after.map(w => w.word.trim())].join(" "));
  const at = (word: string) => aligned.find(w => w.word === word)!;
  assert.ok(at("앞299").end >= r3(299 * 0.2) && at("앞299").end <= r3(299 * 0.2 + 0.18));
  assert.equal(at("뒤0").start, 100);
  assert.equal(at("뒤299").start, r3(100 + 299 * 0.2));
  // Interpolated words spread across the 40 s the Whisper words skip, not one instant.
  assert.ok(at("중간0").start >= at("앞299").end - 1e-9);
  assert.ok(at("중간119").end > 90 && at("중간119").end <= 100);
  assert.ok(at("중간119").end - at("중간0").start > 30);
  assert.ok(monotonic(aligned));
});

test("30분이 넘는 원본도 제한 시간 안에 시각을 유지한 채 정렬한다", () => {
  const words = series("단어", 5700, 0, 1 / 3);
  const text = words.map((w, i) => (i % 97 === 0 ? "음 " : "") + w.word.trim()).join(" ");
  const started = performance.now();
  const aligned = alignApiText(words, text);
  const elapsed = performance.now() - started;
  const at = (word: string) => aligned.find(w => w.word === word)!;
  assert.equal(at("단어0").start, 0);
  assert.equal(at("단어2849").start, r3(2849 / 3));
  assert.equal(at("단어5699").start, r3(5699 / 3));
  assert.equal(aligned.filter(w => w.match === 1).length, 5700);
  assert.ok(monotonic(aligned));
  assert.ok(elapsed < 25_000, `30분 정렬이 ${Math.round(elapsed)}ms 걸렸다`);
});

test("띠 밖으로 밀리는 큰 누락·추가가 있어도 시각이 뒤집히지 않는다", () => {
  const noise = Array.from({ length: 900 }, (_, i) => ({ word: " 잡음", start: i * 0.05, end: i * 0.05 + 0.04 }));
  const speech = series("말", 2000, 45, 0.5);
  const aligned = alignApiText([...noise, ...speech], speech.map(w => w.word.trim()).join(" "));
  const at = (word: string) => aligned.find(w => w.word === word)!;
  assert.equal(at("말0").start, 45);
  assert.equal(at("말1999").start, r3(45 + 1999 * 0.5));
  assert.equal(aligned.filter(w => w.match === 1).length, 2000);
  assert.ok(monotonic(aligned));
  // Everything stays inside the Whisper timeline.
  assert.ok(aligned.every(w => w.start >= 0 && w.end <= 45 + 2000 * 0.5));
});
