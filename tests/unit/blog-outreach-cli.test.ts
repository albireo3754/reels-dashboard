import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import * as bunTable from "../../pipelines/blog-outreach-bun/command";
import type { OptionRecord } from "../../src/agent/cli/command";
import { blogOutreach, findBun, findRunner } from "../../src/agent/cli/offline/blog-outreach";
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

test("what follows a known command reaches bun as written, however odd, and its answer comes back as written", async () => {
  await withFake(async (dir, bun) => {
    for (const args of [
      ["--db", "x", "candidates", "--lim", "-3"],
      ["candidates", "--limit", "-3", "--limit=5", "--limit", "7"],
      ["candidates", "--limitt", "3", "--unscored=yes"],
      ["result", "--action-id", "a b", "--result", "nope", "--note", "", "--note", "$HOME \"q\" 'x'"],
      ["finish", "--action-id=1", "--result=failed", "--", "extra"],
      ["export", "nope"],
      ["start", "2026-11-28T14:00:00+09:00", "--no-jitter", "--no-jitter"],
      ["start"],
      ["neighbor-sync", "--only", "a_blog,b_blog", "--lock-wait-min", "0"],
    ]) {
      const result = await reels(["blog-outreach", ...args], baseEnv(dir, { REELS_BUN: bun, FAKE_EXIT: "2" }));
      assert.deepEqual(result, { code: 2, stdout: '{"ok": true, "data": "from fake bun"}\n', stderr: "fake stderr\n" }, args.join(" "));
      assert.equal(await readFile(path.join(dir, "args"), "utf8"), [source, ...args, ""].join("\n"), args.join(" "));
    }
  });
});

test("the real records judge their own arguments", { skip: !realBun() && "bun not installed" }, async () => {
  await withFake(async (dir) => {
    const env = baseEnv(dir, { REELS_BUN: realBun()! });
    const read = await reels(["blog-outreach", "candidates", "--lim", "-3", "--limit", "-1"], env);
    assert.deepEqual(read, { code: 0, stdout: '{"ok": true, "data": {"total": 0, "candidates": []}}\n', stderr: "" });
    for (const [args, message] of [
      [["candidates", "--limt", "3"], "unrecognized arguments: --limt"],
      [["export", "nope"], "argument dataset: invalid choice: 'nope'"],
      [["select"], "the following arguments are required: --post-url"],
    ] as const) {
      const { code, stdout, stderr } = await reels(["blog-outreach", ...args], env);
      assert.deepEqual([code, stdout], [2, ""], args.join(" "));
      assert.match(stderr, /^usage: blog-outreach /);
      assert.ok(stderr.includes(`blog-outreach: error: ${message}`), stderr);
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
  const nowhere = { REELS_BUN: "/nonexistent/bun" };
  for (const args of [["blog-outreach"], ["blog-outreach", "--help"], ["blog-outreach", "nope", "--help"], ["help", "blog-outreach"]]) {
    const { io: value, stdout } = io(nowhere);
    assert.equal(await run(args, value), 0, args.join(" "));
    assert.match(stdout().data.help, /^Usage: reels blog-outreach <init\|ingest\|/);
    assert.match(stdout().data.help, /^Example: reels blog-outreach /m);
  }
  for (const args of [["result", "-h"], ["finish", "--help"], ["--db", "x", "result", "--action-id", "a", "--help"]]) {
    const { io: value, stdout } = io(nowhere);
    assert.equal(await run(["blog-outreach", ...args], value), 0, args.join(" "));
    assert.match(stdout().data.help, /^Usage: reels blog-outreach result --action-id <id>/);
  }
  for (const [args, didYouMean] of [
    [["strat"], ["start"]],
    [["candidate", "--limit", "3"], ["candidates"]],
    [["nope"], []],
    [["--db", "x"], undefined],
  ] as const) {
    const { io: value, stdout } = io(nowhere);
    assert.equal(await run(["blog-outreach", ...args], value), 2, args.join(" "));
    const { error } = stdout();
    assert.equal(error.code, "USAGE");
    assert.equal(error.writeOutcome, "not_applied");
    assert.deepEqual(error.didYouMean, didYouMean, args.join(" "));
    assert.match(error.message, /candidates/, "the message lists the commands");
  }
});

test("the record says what the Bun program takes: commands, options and the values of both", () => {
  const shape = (options: Record<string, { type: string; required?: boolean; choices?: readonly string[] }>) =>
    Object.fromEntries(
      Object.entries(options).map(([name, { type, required = false, choices = [] }]) => [name, { value: type !== "boolean", required, choices: [...choices] }]),
    );
  assert.deepEqual(Object.keys(blogOutreach.actions), Object.keys(bunTable.commands));
  assert.deepEqual(shape(blogOutreach.globalOptions), shape(bunTable.globalOptions));
  for (const [name, spec] of Object.entries(bunTable.commands)) {
    const { options, positionals = [], aliases = [] } = blogOutreach.actions[name];
    assert.deepEqual(shape(options as Record<string, OptionRecord>), shape(spec.options), name);
    assert.deepEqual(
      positionals.map(({ name, choices = [], rest = false }) => ({ name, choices: [...choices], rest })),
      (spec.positionals ?? []).map(({ name, choices = [], rest = false }) => ({ name, choices: [...choices], rest })),
      name,
    );
    assert.deepEqual([...aliases], Object.keys(bunTable.aliases).filter((alias) => bunTable.aliases[alias] === name), name);
    for (const example of blogOutreach.actions[name].examples)
      assert.equal(bunTable.parseArguments(example.split(" ").slice(2)).command, name, example);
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
