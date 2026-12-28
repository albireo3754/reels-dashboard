import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import path from "node:path";
import { callAgent } from "../../src/middleware/agent/agent-socket";
import { startMain } from "../fixtures/desktop-main";

const minute = 60_000;
const kst = (at: number) => new Date(at + 9 * 60 * minute).toISOString();
const bookedAnHourAgo = Math.floor(Date.now() / minute - 60) * minute;
const owner = "example_owner";
const posts = {
  first: { title: "숲길 산책", url: `https://blog.naver.com/${owner}/111111111` },
  second: { title: "바닷가 산책", url: `https://blog.naver.com/${owner}/222222222` },
};
const publicPosts = [posts.first];
const hooks: { url: string; status: number }[] = [];
const transcribed: string[] = [];
const speech = { text: "안녕하세요, 반갑습니다." };

const rss = () => `<rss><channel><link>https://blog.naver.com/${owner}</link>${publicPosts.map((post) =>
  `<item><title>${post.title}</title><author>${owner}</author><link>${post.url}</link><pubDate>${new Date(bookedAnHourAgo).toUTCString()}</pubDate></item>`).join("")}</channel></rss>`;
const page = (post: typeof posts.first) => {
  const [y, m, d, h, min] = kst(bookedAnHourAgo).split(/\D/);
  return `<html><head><meta property="og:title" content="${post.title}"><meta property="og:url" content="${post.url}"></head><body>
    <span class="se_publishDate">${y}. ${Number(m)}. ${Number(d)}. ${h}:${min}</span><div class="se-main-container">
    <p class="se-text-paragraph">${post.title} 첫 문장</p><p class="se-text-paragraph">${post.title} 끝 문장</p></div></body></html>`;
};
const local = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (new URL(url).hostname === "127.0.0.1") return local(input, init);
  if (url.startsWith("https://rss.blog.naver.com/")) return new Response(rss());
  if (url.startsWith("https://blog.naver.com/PostView.naver"))
    return new Response(page(Object.values(posts).find((post) => post.url.endsWith(new URL(url).searchParams.get("logNo")!))!));
  if (url === "https://hook.example.com/") {
    const status = hooks.length ? 200 : 503;
    hooks.push({ url: JSON.parse(String(init!.body)).data.url, status });
    return new Response("", { status });
  }
  if (url === "https://api.openai.com/v1/audio/transcriptions") {
    transcribed.push(String((init!.body as FormData).get("prompt")));
    return Response.json(speech);
  }
  throw new Error(`Unexpected request: ${url}`);
};

const words = [{ word: " 안녕하세요", start: 0, end: 0.8, p: 0.9 }, { word: " 반갑습니다", start: 0.8, end: 1.7, p: 0.9 }];
const card = (id: string, more: object) =>
  ({ id, title: id, stage: "review", date: "2026-10-24", shared: false, publicURL: "", nextAction: "확인", ...more });
const footage = (file: string) => ({ role: "footage", path: file, label: "촬영 원본" });
const booking = (post: keyof typeof posts, folder: string) => card(post, {
  resources: [{ role: "document", path: path.join(folder, `${post}.md`), label: "원고" }],
  publications: [{ channel: "blog", status: "scheduled", scheduledAt: kst(bookedAnHourAgo).slice(0, 19) + "+09:00", url: "" }],
});

let answerPhotosRequest: (method: string, args: Record<string, string>) => unknown = () => ({});
let helper: Server;
let main: Awaited<ReturnType<typeof startMain>>;
let clip: string, episode: string;

before(async () => {
  main = await startMain({ REELS_DEMO: "0", REELS_BACKGROUND_QA: "0" }, async (folder, profile) => {
    clip = path.join(folder, "clip.one.mov");
    episode = path.join(folder, "EP07");
    const script = async (file: string, body: string) => {
      const target = path.join(folder, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "#!/bin/sh\n" + body);
      await chmod(target, 0o755);
    };
    const probe = `case "$*" in *json*) echo '{"streams":[{"width":100,"height":200,"avg_frame_rate":"30/1"}],"format":{"duration":"2"}}';; *) echo 2;; esac\n`;
    const encode = 'for last; do :; done\necho encoded > "$last"\n';
    for (const bin of ["bin", "native/editor-engine/.build/runtime/bin"]) {
      await script(`${bin}/ffprobe`, probe);
      await script(`${bin}/ffmpeg`, encode);
    }
    await script("native/editor-engine/.build/runtime/bin/reels-slowmo", `if [ "$1" = render ]; then
  echo slow > "$(sed 's/.*"output":"\\([^"]*\\)".*/\\1/' "$2")"
fi
echo '{"type":"result","width":100,"height":200,"duration":20,"fps":30,"frames":1}'
`);
    await mkdir(path.join(folder, "native/photosindex/.build/PhotosIndex.app"), { recursive: true });
    const waitForTheTestToListen = `echo "$PHOTOSINDEX_SOCKET_PATH" > "$HOME/socket.tmp"
mv "$HOME/socket.tmp" "$HOME/socket"
until [ -e "$PHOTOSINDEX_SOCKET_PATH" ]; do sleep 0.05; done
echo '{"protocolVersion":1}'
`;
    await script("native/photosindex/.build/photosindex", waitForTheTestToListen);
    await writeFile(clip, "synthetic footage");
    await mkdir(path.join(episode, "source"), { recursive: true });
    await mkdir(path.join(episode, "work"));
    await writeFile(path.join(episode, "source/talk.mov"), "synthetic footage");
    const stt = path.join(folder, "stt");
    await mkdir(stt);
    for (const name of ["transcript.json", "transcript.md"]) await writeFile(path.join(stt, name), name);
    await writeFile(path.join(stt, "words.json"), JSON.stringify(words));
    for (const [name, { title }] of Object.entries(posts))
      await writeFile(path.join(folder, `${name}.md`),
        `---\nmarkup: 1\ntitle: "${title}"\nmedia: ./media\n---\n<Bundle id="B01" name="산책" question="어땠나">\n¶ P1\n${title} 첫 문장\n${title} 끝 문장\n</Bundle>\n`);
    const secret = path.join(folder, "secret"), credentials = path.join(folder, "credentials.env");
    await writeFile(secret, "test-secret\n");
    await writeFile(credentials, "OPENAI_API_KEY=" + ["sk", "proj", "test"].join("-") + "\n", { mode: 0o600 });
    await writeFile(path.join(profile, "naver-blog-owner.json"), JSON.stringify({ blogId: owner }));
    await writeFile(path.join(profile, "blog-publish-webhook.json"), JSON.stringify({ url: "https://hook.example.com/", secretFile: secret }));
    await writeFile(path.join(profile, "dashboard.json"), JSON.stringify({
      schemaVersion: 1, updatedAt: new Date().toISOString(),
      projects: [
        booking("first", folder), booking("second", folder),
        card("clip", { resources: [footage(clip), footage(episode)] }),
        card("episode", { title: "후라이윤 EP07", resources: [footage(path.join(episode, "source/talk.mov"))] }),
        card("empty-episode", { title: "후라이윤 EP08" }),
        card("two-sources", { title: "후라이윤 EP09", resources: [footage(clip), footage(path.join(episode, "source/talk.mov"))] }),
      ],
    }));
    return {
      PATH: path.join(folder, "bin") + path.delimiter + process.env.PATH,
      REELS_NOTES_AUTOMATION_DISABLED: "1",
      REELS_ASIDE_BIN: "/usr/bin/false",
      REELS_API_CREDENTIALS_FILE: credentials,
      REELS_EPISODE_STT_FIXTURE: stt,
    };
  });
  await until(() => stat(path.join(main.profile, "agent/connection.json")).then(() => true, () => false));
});

async function until(done: () => boolean | Promise<boolean>) {
  for (const deadline = Date.now() + 20_000; !(await done());) {
    if (Date.now() > deadline) throw new Error("Waited too long");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const load = async (id: string) => (await main.invoke("loadDashboard")).projects.find((project: any) => project.id === id);
const blogStatus = async (id: string) => (await load(id)).publications[0].status;
const agent = (name: string, args: object) => callAgent(main.profile, name, args);
function answerDialogsInOrder(name: "showOpenDialog" | "showSaveDialog", ...answers: (string | null)[]) {
  const asked: any[] = [];
  main.dialog[name] = async (_parent, options) => {
    asked.push(options);
    const file = answers.shift() ?? null;
    return { canceled: file === null, filePath: file ?? "", filePaths: file === null ? [] : [file] };
  };
  return asked;
}

test("the app start checks an overdue booking, and waking the Mac checks again and resends the notification", async () => {
  await until(() => hooks.length === 1);
  assert.deepEqual([await blogStatus("first"), await blogStatus("second")], ["published", "scheduled"]);
  assert.deepEqual(hooks, [{ url: posts.first.url, status: 503 }]);
  const queue = path.join(main.profile, "blog-publish-webhook-queue.json");
  const queued = async () => JSON.parse(await readFile(queue, "utf8")).map((item: any) => item.attempts);
  await until(async () => (await queued())[0] === 1);

  publicPosts.push(posts.second);
  const wakeAndSeeWhetherTheCheckRan = async () => {
    main.powerMonitor.emit("resume");
    return hooks.length === 3 && !(await queued()).length;
  };
  await until(wakeAndSeeWhetherTheCheckRan);
  assert.equal(await blogStatus("second"), "published");
  assert.deepEqual(hooks.slice(1), [posts.first, posts.second].map(({ url }) => ({ url, status: 200 })));
});

test("a GIF is offered next to its source and always ends with .gif", async () => {
  assert.equal(await main.invoke("contentMedia:gif", "clip", clip), null);
  await assert.rejects(main.invoke("contentMedia:gif", "clip", episode), /GIF_SOURCE: 영상 파일을 선택해주세요/);
  await writeFile(path.join(main.folder, "named.gif"), "replaced: the save panel already asked");
  const asked = answerDialogsInOrder("showSaveDialog", path.join(main.folder, "named"), path.join(main.folder, "UPPER.GIF"));
  assert.equal((await main.invoke("contentMedia:gif", "clip", clip)).outputPath, path.join(main.folder, "named.gif"));
  assert.equal((await main.invoke("contentMedia:gif", "clip", clip)).outputPath, path.join(main.folder, "UPPER.GIF"));
  assert.deepEqual(asked[0], {
    title: "무음 GIF 저장", defaultPath: path.join(main.folder, "clip.one.gif"),
    filters: [{ name: "GIF 이미지", extensions: ["gif"] }],
  });
});

test("a slow copy is named after its speed, and settings that are not numbers are ignored", async () => {
  const asked = answerDialogsInOrder("showSaveDialog", path.join(main.folder, "slow"), path.join(main.folder, "slow.MP4"), null);
  const first = await main.invoke("contentMedia:slowmo", "clip", clip, { speed: 0.25, start: 1, end: 3 });
  assert.deepEqual([first.state, first.outputPath], ["succeeded", path.join(main.folder, "slow.mov")]);
  assert.deepEqual([first.result.speed, first.result.start, first.result.end], [0.25, 1, 3]);
  const second = await main.invoke("contentMedia:slowmo", "clip", clip, { speed: "0.25", start: NaN });
  assert.deepEqual([second.outputPath, second.result.speed, second.result.start], [path.join(main.folder, "slow.MP4"), 0.5, 0]);
  assert.equal(await main.invoke("contentMedia:slowmo", "clip", clip), null);
  assert.deepEqual(asked.map((options) => path.basename(options.defaultPath)), ["clip.one-slow25.mov", "clip.one-slow50.mov", "clip.one-slow50.mov"]);
  assert.deepEqual([asked[0].title, asked[0].filters], ["슬로우 영상 저장", [{ name: "동영상", extensions: ["mov", "mp4"] }]]);
  await assert.rejects(main.invoke("contentMedia:slowmo", "clip", episode), /SLOWMO_SOURCE: 영상 파일을 선택해주세요/);
});

test("Photos requests run one at a time, and evidence is readable only from the folder made for it", async () => {
  const listening = until(() => stat(path.join(main.folder, "socket")).then(() => true, () => false)).then(async () => {
    helper = createServer((socket) => socket.on("data", async (data) => {
      const { id, method, arguments: args } = JSON.parse(String(data));
      const answer = await Promise.resolve().then(() => answerPhotosRequest(method, args)).then(
        (value) => ({ ok: true, payload: Buffer.from(JSON.stringify(value)).toString("base64") }),
        (error) => ({ ok: false, error: { code: error.message, message: "" } }));
      socket.end(JSON.stringify({ protocolVersion: 1, id, ...answer }) + "\n");
    }));
    helper.listen((await readFile(path.join(main.folder, "socket"), "utf8")).trim());
  });
  const seen: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const group = { id: "g", level: "fine", localDate: "2026-08-13", assetIDs: ["a"], warnings: [] };
  let sample = "", date = "2026-08-13", run = "run-1";
  answerPhotosRequest = async (method, args) => {
    seen.push(method);
    if (method === "status") return { permission: "authorized" };
    if (method === "sync") {
      if (run === "run-1") await held;
      date = args.date!;
      return { indexRunID: run, localDate: args.date };
    }
    if (method === "groups.list") {
      if (args.date && args.date !== date) throw new Error("index-date-mismatch");
      return { indexRunID: run, level: "fine", groups: [{ ...group, localDate: date }] };
    }
    if (method === "groups.inspect") {
      sample = path.join(args.output!, "sample.jpg");
      await writeFile(sample, "image");
      return { indexRunID: run, sampleFiles: [args.page === "2" ? clip : sample],
        packet: { assets: [{ id: "a", mediaKind: "video", publicFilename: "IMG_1.MOV", durationSeconds: 7 }] } };
    }
    return { method };
  };
  const sync = main.invoke("request", "sync", { date: "2026-08-13" });
  const list = main.invoke("request", "groups.list", { level: "fine" });
  await listening;
  await until(() => seen.includes("sync"));
  const statusWhileSyncIsHeld = await main.invoke("request", "status");
  assert.equal(statusWhileSyncIsHeld.permission, "authorized");
  assert.equal(seen.includes("groups.list"), false);
  release();
  await Promise.all([sync, list]);

  await main.invoke("request", "groups.inspect", { id: "g", "index-run": run, page: "1" });
  assert.equal(path.dirname(path.dirname(sample)), path.join(main.profile, "evidence"));
  assert.equal(await main.invoke("imageURL", sample), "data:image/jpeg;base64," + Buffer.from("image").toString("base64"));
  await assert.rejects(main.invoke("imageURL", clip), /Image access was not granted|File access was not granted/);
  await assert.rejects(main.invoke("request", "groups.inspect", { id: "g", "index-run": run, page: "2" }), /Evidence escaped output directory/);
  await assert.rejects(main.invoke("request", "groups.inspect", { id: "g", output: "/tmp" }), /Invalid command argument/);
  const day = await main.invoke("photosCatalog:day", { localDate: "2026-08-13", includeAssets: true });
  assert.deepEqual([day.permission, day.assets[0].publicFilename, day.assets[0].durationSeconds], ["authorized", "IMG_1.MOV", 7]);

  const checkThatIndexesTheDayAgain = ["status", "groups.list", "sync", "groups.list"];
  const checkOfTheIndexedDay = ["status", "groups.list"];
  run = "run-2";
  seen.length = 0;
  assert.equal((await main.invoke("photosCatalog:verify", { localDate: "2026-08-14" })).localDate, "2026-08-14");
  assert.deepEqual(seen, checkThatIndexesTheDayAgain);
  seen.length = 0;
  assert.equal((await agent("reels_photos_catalog_verify", { localDate: "2026-08-14" })).localDate, "2026-08-14");
  assert.deepEqual(seen, checkOfTheIndexedDay);
  answerPhotosRequest = () => { throw new Error("helper-broken"); };
  await assert.rejects(main.invoke("photosCatalog:verify", { localDate: "2026-08-14" }), /helper-broken/);
});

test("an audio transcript is saved to a new file only, and silence writes none", async () => {
  const outputPath = path.join(main.folder, "talk.txt");
  const run = (more = {}) => agent("reels_transcribe_audio", { filePath: clip, outputPath, ...more });
  assert.deepEqual(await run({ context: "회의" }), { provider: "openai", text: speech.text, outputPath });
  assert.equal(await readFile(outputPath, "utf8"), speech.text + "\n");
  assert.equal((await stat(outputPath)).mode & 0o777, 0o600);
  assert.deepEqual(transcribed.splice(0), ["회의"]);
  await assert.rejects(run(), /outputPath에 이미 파일이 있어요. 기존 파일은 덮어쓰지 않아요/);
  assert.equal(transcribed.length, 0);
  await rm(outputPath);
  const { text } = speech;
  speech.text = " ";
  assert.deepEqual(await run(), { provider: "openai", text: "", empty: true });
  await assert.rejects(stat(outputPath), /ENOENT/);
  speech.text = text;
  transcribed.length = 0;
});

test("a key file named at the start is used instead of the settings, and a bad request repeats nothing it was sent", async () => {
  const value = "sk-proj-" + "a".repeat(40);
  assert.deepEqual(await main.invoke("apiCredits:saveKey", { provider: "openai", value }), { ok: false, issue: "pinned" });
  const [openai, claude] = await main.invoke("apiCredits:keys");
  assert.deepEqual([openai.pinned, openai.stored, openai.active], [true, false, { source: "file", tail: "" }]);
  assert.deepEqual([claude.pinned, claude.active], [true, { source: null, tail: "" }]);
  for (const bad of [{ provider: "openai", value, more: 1 }, { provider: value, value }, { provider: "openai", value: value.repeat(200) }, value, undefined])
    await assert.rejects(main.invoke("apiCredits:saveKey", bad), (error: Error) => !/aaaa/.test(String(error.stack)) && /API 키 요청/.test(error.message));
  await assert.rejects(main.invoke("apiCredits:removeKey", value), (error: Error) => !/aaaa/.test(String(error.stack)));
  await assert.rejects(stat(path.join(main.profile, "api-keys.json")), /ENOENT/);
});

test("an episode transcript is linked to its card, from the card and from the agent tool", { skip: process.platform !== "darwin" }, async () => {
  const source = path.join(episode, "source/talk.mov"), work = path.join(episode, "work");
  const whisper = ["transcript.json", "words.json", "transcript.md"], api = ["transcript.api.json", "transcript.api.md"];
  const run = (projectId: string, more = {}) => agent("reels_transcribe_episode", { projectId, ...more });
  await assert.rejects(run("clip"), /유튜브 회차 카드를 선택해 주세요/);
  await assert.rejects(run("empty-episode"), /이 회차 카드에 연결된 영상 원본이 없어요/);
  await assert.rejects(run("two-sources"), /이 회차 카드에 영상 원본이 여러 개예요/);
  await assert.rejects(run("empty-episode", { sourcePath: clip }), /작업 폴더를 자동으로 찾을 수 없어요/);
  await assert.rejects(run("empty-episode", { sourcePath: path.join(main.folder, "first.md") }), /MOV, MP4 또는 M4V 촬영 원본을/);

  const both = await Promise.allSettled([main.invoke("episodeTranscription:run", "episode", source), run("episode")]);
  assert.deepEqual(both.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.match(String((both.find((result) => result.status === "rejected") as PromiseRejectedResult).reason), /다른 회차 원본을 전사 중이에요/);

  main.sent.length = 0;
  assert.deepEqual(await main.invoke("episodeTranscription:run", "episode", source), { directory: work, reused: true, api: { status: "reused", directory: work } });
  assert.ok(main.sent.includes("dashboard:changed"));
  assert.deepEqual(await run("episode"), {
    projectId: "episode", sourcePath: source, directory: work, reused: true, files: whisper.map((name) => path.join(work, name)),
    api: { status: "reused", directory: work, files: api.map((name) => path.join(work, name)) },
  });
  assert.deepEqual(transcribed, ["후라이윤 유튜브 토크. 후라이윤 EP07"]);
  assert.deepEqual((await load("episode")).resources, [
    footage(source), ...[...whisper, ...api].map((name) => ({ role: "document", label: "talk.mov · " + name, path: path.join(work, name) })),
  ]);

  const cancelled = null;
  const chosenSource = clip;
  const chosenWorkFolder = path.join(main.folder, "chosen");
  await mkdir(chosenWorkFolder);
  const asked = answerDialogsInOrder("showOpenDialog", cancelled, chosenSource, cancelled, chosenSource, chosenWorkFolder);
  assert.equal(await main.invoke("episodeTranscription:run", "empty-episode"), null);
  assert.equal(await main.invoke("episodeTranscription:run", "empty-episode"), null);
  assert.equal((await main.invoke("episodeTranscription:run", "empty-episode")).directory, chosenWorkFolder);
  assert.deepEqual(asked.slice(0, 1).concat(asked.slice(-1)), [
    { title: "회차에 연결하고 전사할 촬영 원본", properties: ["openFile"], filters: [{ name: "촬영 영상", extensions: ["mov", "mp4", "m4v"] }] },
    { title: "이 회차의 전사 결과를 저장할 작업 폴더", defaultPath: main.folder, properties: ["openDirectory", "createDirectory"] },
  ]);
  await assert.rejects(main.invoke("episodeTranscription:run", "episode", clip));
});

test("quitting stops the booking checks", async () => {
  const before = main.powerMonitor.listenerCount("resume");
  await main.stop();
  assert.equal(main.powerMonitor.listenerCount("resume"), before - 1);
});

after(() => helper?.close());
