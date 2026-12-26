import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { run } from "../../src/agent/cli/run";
import { createAgentDispatch, type AgentPorts } from "../../src/agent/tools";
import { ICloudDownload } from "../../src/backend/publishing/icloud-download";
import { AgentSession } from "../../src/domain/editing/agent-session";
import { SlowmoService, type SlowmoRunner } from "../../src/engine/slowmo";
import { startAgentSocket } from "../../src/middleware/agent/agent-socket";

// `--wait` on the jobs that are not renders; reels-cli.test.ts has the renders. Each job names its id and its end
// states its own way, so every case runs for both: slow motion answers `id` and `succeeded`, a download `jobId`.

type Json = Record<string, any>;
type Call = { name: string; args: Json };
const jobId = "22222222-2222-4222-8222-222222222222";

async function reels(root: string, args: string[], onStderr: (text: string) => void = () => {}) {
  let stdout = "", stderr = "";
  const code = await run(args, {
    stdin: () => Readable.from([]),
    stdout: (text) => (stdout += text),
    stderr: (text) => { stderr += text; onStderr(text); },
    env: { REELS_USER_DATA: root },
    cwd: () => root,
    pollMs: 5,
  });
  assert.equal(stdout.split("\n").length, 2, "stdout is one line");
  const { error, data } = JSON.parse(stdout);
  assert.equal(code, error?.exitCode ?? 0, stdout);
  return { code, error, data, stderr } as { code: number; error: Json; data: any; stderr: string };
}

async function openApp(t: TestContext, dispatch: (name: string, args: any) => Promise<unknown>) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-wait-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const calls: Call[] = [];
  const close = await startAgentSocket(root, (name, args: any) => {
    calls.push({ name, args });
    return dispatch(name, args);
  });
  t.after(close);
  return { root, calls, close };
}

const jobs = [
  {
    title: "slow motion",
    start: ["start-slowmo", "--source-path", "/abs/in.mov", "--output-path", "/abs/out.mov", "--wait"],
    startTool: "reels_start_slowmo",
    pollTool: "reels_get_slowmo_job",
    resume: `reels get-slowmo-job --job-id ${jobId} --wait`,
    started: { id: jobId, state: "queued", percent: 0 },
    job: (state: string, more: Json = {}): Json => ({ id: jobId, state, percent: 40, outputPath: "/abs/out.mov", ...more }),
    failure: { state: "failed", error: "SLOWMO_ENCODE: boom" },
    message: "SLOWMO_ENCODE: boom",
    progress: "running 40%",
    missing: "SLOWMO_JOB: gone",
    list: /slowmoJobs/,
  },
  {
    title: "iCloud download",
    start: ["start-icloud-download", "--paths", '["/abs/a.mov"]', "--wait"],
    startTool: "reels_start_icloud_download",
    pollTool: "reels_get_icloud_download_job",
    resume: `reels get-icloud-download-job --job-id ${jobId} --wait`,
    started: { jobId, state: "running", reused: false, disk: [] },
    job: (state: string, more: Json = {}): Json => ({
      jobId, state, totals: { files: 4, alreadyLocal: 1, downloaded: 1, copied: 0, failed: 0 }, files: [], ...more,
    }),
    failure: { state: "failed", error: { code: "PROVIDER_ERROR", message: "PROVIDER_ERROR: offline", retryable: true } },
    message: "PROVIDER_ERROR: offline",
    progress: "running 2/4 files",
    missing: "JOB_NOT_FOUND: gone",
    list: /icloudDownloads/,
  },
];

for (const { title, start, startTool, pollTool, resume, started, job, failure, message, progress, missing, list } of jobs) {
  /** The app: the start answers at once, then each read takes the next state and stays on the last. */
  const app = (states: Json[]) => async (name: string) => {
    if (name === startTool) return started;
    assert.equal(name, pollTool, "waiting only reads the job");
    return states.length > 1 ? states.shift() : states[0];
  };
  const attach = resume.split(" ").slice(1);

  test(`${title}: --wait answers with the finished job`, async (t) => {
    const { root, calls } = await openApp(t, app([job("running"), job("succeeded", { result: "x" })]));
    const { code, data, stderr } = await reels(root, start);
    assert.equal(code, 0);
    assert.deepEqual(data, job("succeeded", { result: "x" }));
    assert.deepEqual(calls.map(({ name }) => name), [startTool, pollTool, pollTool]);
    assert.deepEqual(calls[1].args, { jobId });
    assert.ok(stderr.includes(jobId) && stderr.includes(progress), stderr);
  });

  test(`${title}: a failed or cancelled job has its own exit code, and only with --wait`, async (t) => {
    const states = [job("failed", failure)];
    const { root } = await openApp(t, app(states));
    const failed = await reels(root, start);
    assert.partialDeepStrictEqual(failed.error, {
      code: "JOB_FAILED", exitCode: 8, message, retry: "no", writeOutcome: "applied", jobId, job: job("failed", failure),
    });
    assert.ok(!("next" in failed.error), "it is over");
    const read = attach.slice(0, -1);
    assert.equal((await reels(root, read)).data.state, "failed");
    assert.partialDeepStrictEqual((await reels(root, attach)).error, { code: "JOB_FAILED", exitCode: 8, writeOutcome: "none" });
    states[0] = job("cancelled");
    assert.partialDeepStrictEqual((await reels(root, start)).error, {
      code: "JOB_CANCELLED", exitCode: 9, retry: "no", writeOutcome: "applied", jobId,
    });
  });

  test(`${title}: a time limit, a signal and a closed app leave the job running and say how to go on`, async (t) => {
    const { root, calls, close } = await openApp(t, app([job("running")]));
    const going = { retry: "safe", writeOutcome: "applied", jobId, next: [resume], job: { state: "running" } };
    const timedOut = await reels(root, [...start, "--wait-timeout", "0.05"]);
    assert.partialDeepStrictEqual(timedOut.error, { code: "WAIT_TIMEOUT", exitCode: 10, ...going });
    assert.match(timedOut.error.message, /keeps running in the app/);
    assert.doesNotMatch(timedOut.error.message, /render/);
    let sent = false;
    const interrupted = await reels(root, start, (text) => {
      if (sent || !text.includes(progress)) return;
      sent = true;
      process.emit("SIGTERM");
    });
    assert.partialDeepStrictEqual(interrupted.error, { code: "INTERRUPTED", exitCode: 143, ...going });
    assert.doesNotMatch(interrupted.error.message, /render/);
    let closing: Promise<void> | undefined;
    const closed = await reels(root, start, (text) => {
      if (text.includes(progress)) closing ??= close();
    });
    await closing;
    assert.partialDeepStrictEqual(closed.error, { code: "APP_OFFLINE", exitCode: 3, ...going });
    assert.equal(calls.filter(({ name }) => name === startTool).length, 3, "nothing is started again");
  });

  test(`${title}: a job the app no longer has, and an answer that is no job`, async (t) => {
    let answer = async (): Promise<unknown> => { throw new Error(missing); };
    const { root } = await openApp(t, async (name) => (name === startTool ? started : answer()));
    const lost = await reels(root, start);
    assert.partialDeepStrictEqual(lost.error, {
      code: missing.split(":")[0], exitCode: 4, retry: "no", writeOutcome: "applied", jobId, next: ["reels get-app-state"],
    });
    assert.match(lost.error.hint, list);
    // A state this version does not know may be an end, so waiting on would never stop.
    for (const other of [null, { state: "running" }, job("paused"), { ...job("running"), [("id" in started) ? "id" : "jobId"]: 1 }]) {
      answer = async () => other;
      assert.partialDeepStrictEqual((await reels(root, attach)).error, { code: "RESPONSE_INVALID", exitCode: 7, retry: "safe" });
    }
  });
}

test("a page asked for while waiting on a download is the page of the last answer", async (t) => {
  const states = ["running", "running", "succeeded"];
  const { root, calls } = await openApp(t, async () => ({ jobId, state: states.shift() }));
  await reels(root, ["get-icloud-download-job", jobId, "--limit", "2", "--offset", "4", "--wait"]);
  assert.deepEqual(calls.map(({ args }) => args), Array(3).fill({ jobId, limit: 2, offset: 4 }));
});

test("--wait on a tool without a job names the ones that have one", async (t) => {
  const { root, calls } = await openApp(t, async () => null);
  const { error } = await reels(root, ["convert-gif", "--source-path", "/abs/a.mov", "--output-path", "/abs/a.gif", "--wait"]);
  assert.equal(error.code, "USAGE");
  for (const name of ["start-render", "get-render-job", "start-slowmo", "get-slowmo-job", "start-icloud-download", "get-icloud-download-job"])
    assert.ok(error.message.includes(name), error.message);
  assert.equal(calls.length, 0);
});

/** The app's own services behind the socket, so a renamed state or id breaks a test here. */
async function openServices(t: TestContext) {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "reels-wait-media-")));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const at = (name: string) => path.join(folder, name);
  await mkdir(at("drive"));
  for (const file of ["clip.mov", "drive/a.mov", "drive/b.mov"]) await writeFile(at(file), "synthetic");
  let finish = () => {};
  const encode: SlowmoRunner = (command, argument, onProgress) => {
    if (command === "probe")
      return { done: Promise.resolve({ width: 1080, height: 1920, duration: 10, fps: 30, hdr: false, hasAudio: false }), cancel() {} };
    let cancel = () => {};
    const done = new Promise<Json>((resolve, reject) => {
      cancel = () => reject(new Error("cancelled"));
      finish = async () => {
        await writeFile(JSON.parse(await readFile(argument, "utf8")).output, "video");
        resolve({ width: 1080, height: 1920, fps: 30, durationSeconds: 20, frames: 600, interpolatedFrames: 300 });
      };
      onProgress(50);
    });
    return { done, cancel: () => cancel() };
  };
  const slowmo = new SlowmoService("unused", undefined, encode);
  const status = { directory: false, package: false, ubiquitous: true, dataless: false, downloading: false, requested: false, currency: "current" as const };
  const broken = new Set<string>();
  const downloads = new ICloudDownload({
    root: at("drive"), home: folder, userData: folder, pollMs: 5,
    provider: {
      inspect: async (file) => ({
        ...status, directory: (await stat(file)).isDirectory(), ...(broken.has(file) ? { downloadError: "no network" } : {}),
      }),
      request: async () => assert.fail("everything is local"),
      volume: async () => ({ volume: "v", local: true, ubiquitous: false, availableBytes: 1e12 }),
    },
  });
  t.after(() => downloads.dispose());
  const dispatch = createAgentDispatch({
    session: new AgentSession(),
    editor: { busy: false, activeJobs: () => [], runtime: async () => ({}) },
    slowmo, downloads,
  } as unknown as AgentPorts);
  return { ...(await openApp(t, dispatch as never)), at, broken, slowmo, finish: () => finish() };
}

test("a slow-motion job whose id was lost is in the app state, and can be waited for from there", async (t) => {
  const app = await openServices(t);
  const start = (name: string) => ["start-slowmo", "--source-path", app.at("clip.mov"), "--output-path", app.at(name)];
  await reels(app.root, start("slow.mov"));
  await reels(app.root, start("next.mov"));
  const listed = async (command: string) => {
    const { data } = await reels(app.root, [command]);
    return (command === "status" ? data.app : data).slowmoJobs as Json[];
  };
  const [next, first, ...more] = await listed("get-app-state");
  assert.equal(more.length, 0);
  assert.equal(next.outputPath, app.at("next.mov"), "the latest comes first");
  assert.partialDeepStrictEqual(next, { state: "queued" });
  assert.partialDeepStrictEqual(first, { state: "running", outputPath: app.at("slow.mov"), sourcePath: app.at("clip.mov") });
  assert.deepEqual((await listed("status")).map(({ id }) => id), [next.id, first.id]);
  let released = false;
  const done = await reels(app.root, ["get-slowmo-job", first.id, "--wait"], (text) => {
    if (released || !text.includes("running")) return;
    released = true;
    app.finish();
  });
  assert.equal(done.data.state, "succeeded");
  assert.equal(done.data.result.frames, 600);
  // The list says how each ended; what came out of it is in the job.
  const ended = (await listed("get-app-state")).find(({ id }) => id === first.id)!;
  assert.equal(ended.state, "succeeded");
  assert.ok(!("result" in ended));
  await app.slowmo.cancel(next.id);
  assert.equal((await reels(app.root, ["get-slowmo-job", next.id, "--wait"])).error.code, "JOB_CANCELLED");
});

test("a download that lost some of its files is a failure that says which ones", async (t) => {
  const app = await openServices(t);
  const start = ["start-icloud-download", "--paths", JSON.stringify([app.at("drive/a.mov"), app.at("drive/b.mov")]), "--wait"];
  const done = await reels(app.root, start);
  assert.equal(done.data.state, "succeeded");
  assert.equal(done.data.totals.alreadyLocal, 2);
  app.broken.add(app.at("drive/b.mov"));
  const { error } = await reels(app.root, start);
  assert.partialDeepStrictEqual(error, { code: "JOB_FAILED", exitCode: 8, writeOutcome: "applied", job: { state: "partial", totals: { failed: 1 } } });
  assert.match(error.message, /no network/);
  assert.match(error.hint, /job\.files\[\]\.error/);
});
