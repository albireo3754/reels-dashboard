import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { findBun, findRunner } from "../../src/agent/cli/offline/blog-outreach";
import { CliError } from "../../src/agent/cli/outcome";
import { run } from "../../src/agent/cli/run";
import type { CliIO } from "../../src/agent/cli/tool-command";

const repo = process.cwd();
const main = path.join(repo, "src/agent/cli/main.ts");
const source = path.join(repo, "pipelines/blog-outreach-bun/cli.ts");

/** A stand-in for bun: records its arguments, stdin and REELS_CLI, then answers like the records. */
const fakeBun = `#!/bin/sh
for argument do printf '%s\\n' "$argument"; done > "$FAKE_DIR/args"
cat > "$FAKE_DIR/stdin"
printf '%s' "$REELS_CLI" > "$FAKE_DIR/reels-cli"
if [ -n "$FAKE_WAIT" ]; then
  trap 'echo TERM > "$FAKE_DIR/signal"; exit 143' TERM
  echo ready > "$FAKE_DIR/ready"
  while :; do sleep 0.05; done
fi
printf '{"ok": true, "data": "from fake bun"}\\n'
printf 'fake stderr\\n' >&2
exit "\${FAKE_EXIT:-0}"
`;

async function withFake(body: (dir: string, bun: string) => Promise<void>) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reels-blog-outreach-")));
  const bin = path.join(dir, "bin");
  await mkdir(bin);
  const bun = path.join(bin, "bun");
  await writeFile(bun, fakeBun);
  await chmod(bun, 0o755);
  try {
    await body(dir, bun);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The real entry, as a separate process: the child inherits its stdio. */
function reels(args: string[], env: NodeJS.ProcessEnv, options: { stdin?: string; onSpawn?: (pid: number) => void } = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", main, ...args], { cwd: repo, env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(options.stdin ?? "");
    options.onSpawn?.(child.pid!);
  });
}
/** The real bun for the end-to-end check: REELS_BUN, else ~/.bun/bin/bun. */
function realBun() {
  for (const candidate of [process.env.REELS_BUN, path.join(homedir(), ".bun/bin/bun")]) if (candidate && existsSync(candidate)) return candidate;
  return undefined;
}
const baseEnv = (dir: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: "/usr/bin:/bin",
  HOME: dir,
  REELS_USER_DATA: path.join(dir, "profile"),
  FAKE_DIR: dir,
  ...extra,
});

test("reels blog-outreach hands arguments, stdin, stdout, stderr and the exit code to bun", async () => {
  await withFake(async (dir, bun) => {
    const args = ["--db", "/tmp/never-opened.sqlite", "ingest", "--file", "-"];
    const result = await reels(["blog-outreach", ...args], baseEnv(dir, { REELS_BUN: bun }), { stdin: '[{"x": "한글"}]' });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '{"ok": true, "data": "from fake bun"}\n');
    assert.match(result.stderr, /fake stderr/);
    assert.deepEqual((await readFile(path.join(dir, "args"), "utf8")).trimEnd().split("\n"), [source, ...args]);
    assert.equal(await readFile(path.join(dir, "stdin"), "utf8"), '[{"x": "한글"}]');
    const launcher = JSON.parse(await readFile(path.join(dir, "reels-cli"), "utf8"));
    assert.equal(launcher[0], process.execPath);
    assert.equal(launcher.at(-1), await realpath(main));

    for (const code of ["1", "2", "7"]) {
      const failed = await reels(["blog-outreach", "select", "--post-url", "x"], baseEnv(dir, { REELS_BUN: bun, FAKE_EXIT: code }));
      assert.equal(String(failed.code), code);
      // The records' line passes through as it is: reels adds no document of its own.
      assert.equal(failed.stdout, '{"ok": true, "data": "from fake bun"}\n');
    }
  });
});

test("bun is found through REELS_BUN, then PATH, then ~/.bun/bin/bun", async () => {
  await withFake(async (dir, bun) => {
    assert.equal(findBun({ REELS_BUN: bun, PATH: "" }), bun);
    assert.equal(findBun({ PATH: `/nonexistent:${path.dirname(bun)}`, HOME: "/nonexistent" }), bun);
    const home = path.join(dir, "home");
    await mkdir(path.join(home, ".bun/bin"), { recursive: true });
    await writeFile(path.join(home, ".bun/bin/bun"), fakeBun);
    await chmod(path.join(home, ".bun/bin/bun"), 0o755);
    assert.equal(findBun({ PATH: "/usr/bin:/bin", HOME: home }), path.join(home, ".bun/bin/bun"));
    assert.throws(() => findBun({ REELS_BUN: path.join(dir, "nope"), PATH: path.dirname(bun) }), (error: CliError) => error.code === "BUN_NOT_FOUND" && /REELS_BUN/.test(error.message));
    assert.throws(() => findBun({ REELS_BUN: path.dirname(bun), PATH: path.dirname(bun) }), (error: CliError) => error.code === "BUN_NOT_FOUND" && /REELS_BUN/.test(error.message));

    const result = await reels(["blog-outreach", "candidates"], baseEnv(dir, { PATH: "/usr/bin:/bin" }));
    assert.equal(result.code, 11);
    const { error } = JSON.parse(result.stdout);
    assert.equal(error.code, "BUN_NOT_FOUND");
    assert.equal(error.writeOutcome, "not_applied");
    // PATH alone is enough.
    const onPath = await reels(["blog-outreach", "candidates"], baseEnv(dir, { PATH: `${path.dirname(bun)}:/usr/bin:/bin` }));
    assert.equal(onPath.code, 0);
  });
});

test("the bundled records beside reels.mjs win over the repository source", async () => {
  await withFake(async (dir) => {
    const bundle = path.join(dir, "cli/reels.mjs");
    await mkdir(path.dirname(bundle));
    await writeFile(bundle, "");
    assert.throws(() => findRunner(bundle), (error: CliError) => error.code === "RUNNER_NOT_FOUND");
    await writeFile(path.join(dir, "cli/blog-outreach.js"), "");
    assert.equal(findRunner(bundle), path.join(dir, "cli/blog-outreach.js"));
    assert.equal(findRunner(main), source);
    assert.throws(() => findRunner(undefined), (error: CliError) => error.code === "RUNNER_NOT_FOUND");
  });
});

test("SIGTERM reaches the records, and reels reports the outcome as unknown", async () => {
  await withFake(async (dir, bun) => {
    let pid = 0;
    const pending = reels(["blog-outreach", "select", "--post-url", "x"], baseEnv(dir, { REELS_BUN: bun, FAKE_WAIT: "1" }), { onSpawn: (id) => (pid = id) });
    for (let tries = 0; tries < 200; tries++) {
      if (await readFile(path.join(dir, "ready"), "utf8").catch(() => "")) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    process.kill(pid, "SIGTERM");
    const result = await pending;
    assert.equal(result.code, 143);
    assert.equal((await readFile(path.join(dir, "signal"), "utf8")).trim(), "TERM");
    const { error } = JSON.parse(result.stdout);
    assert.equal(error.code, "INTERRUPTED");
    assert.equal(error.writeOutcome, "unknown");
    assert.equal(error.retry, "inspect_first");
  });
});

function io(env: NodeJS.ProcessEnv) {
  let stdout = "";
  const value: CliIO = {
    stdin: () => Readable.from([]),
    stdout: (text) => (stdout += text),
    stderr: () => {},
    env,
    cwd: () => repo,
    script: main,
  };
  return { io: value, stdout: () => JSON.parse(stdout) };
}

test("help and argument errors stay reels documents and never start bun", async () => {
  for (const args of [["blog-outreach"], ["blog-outreach", "--help"], ["blog-outreach", "result", "-h"], ["help", "blog-outreach"]]) {
    const { io: value, stdout } = io({ REELS_BUN: "/nonexistent/bun" });
    assert.equal(await run(args, value), 0, args.join(" "));
    assert.match(stdout().data.help, /^Example: reels blog-outreach /m);
  }
  for (const args of [["blog-outreach", "nope"], ["blog-outreach", "--db", "x"]]) {
    const { io: value, stdout } = io({ REELS_BUN: "/nonexistent/bun" });
    assert.equal(await run(args, value), 2, args.join(" "));
    const { error } = stdout();
    assert.equal(error.code, "USAGE");
    assert.ok(error.didYouMean.includes("candidates"));
  }
});

test("start dry-run runs the real records through bun and touches nothing", { skip: !realBun() && "bun not installed" }, async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "reels-blog-outreach-")));
  try {
    const result = await reels(["blog-outreach", "start", "dry-run"], baseEnv(dir, { REELS_BUN: realBun()! }));
    assert.deepEqual(result, { code: 0, stdout: "슬롯 형식이 아니거나 테스트 입력으로 건너뜀\n", stderr: "" });
    await assert.rejects(readFile(path.join(dir, "profile/blog-outreach/outreach.sqlite")));
    const stopped = await reels(["blog-outreach", "vote", "nothex", "55E"], baseEnv(dir, { REELS_BUN: realBun()! }));
    assert.deepEqual(stopped, { code: 1, stdout: "평가 번호 오류\n", stderr: "" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
