import test from "node:test";
import assert from "node:assert/strict";
import {
  codexChildEnvironment,
  userBinDirs,
  withUserBinDirs,
} from "../../src/shared/node/codex-child-env";
import { analysisCodexEnvironment } from "../../src/engine/llm/analysis-codex-isolation";
import { guiCodexEnvironment } from "../../src/desktop/lifecycle/workflow-host";

const HOME = "/Users/fixture";

test("a codex child gets its login, locale and proxy settings and no key", () => {
  const env = codexChildEnvironment({
    HOME,
    CODEX_HOME: `${HOME}/.codex`,
    PATH: "/usr/bin:/bin",
    TMPDIR: "/tmp/one",
    HTTPS_PROXY: "http://proxy.invalid",
    CODEX_API_KEY: "secret",
    OPENAI_API_KEY: "secret",
    CODEX_THREAD_ID: "parent",
    UNRELATED: "also-dropped",
  });
  assert.deepEqual(env, {
    HOME,
    CODEX_HOME: `${HOME}/.codex`,
    PATH: "/usr/bin:/bin",
    TMPDIR: "/tmp/one",
    HTTPS_PROXY: "http://proxy.invalid",
  });
  // An unset variable stays out instead of arriving as an empty string.
  assert.ok(!Object.hasOwn(env, "LANG"));
});

test("user install dirs are prepended once, in their own order, and only when they exist", () => {
  const [brew, local, ...rest] = userBinDirs(HOME);
  assert.equal(brew, "/opt/homebrew/bin");
  assert.equal(local, "/usr/local/bin");
  assert.ok(rest.includes(`${HOME}/.volta/bin`));
  const env = withUserBinDirs(
    { PATH: `/usr/bin:${local}::/bin` },
    (dir) => dir === brew || dir === local,
    HOME,
  );
  // The dir already in PATH keeps its place; the empty entry would put the working folder on PATH.
  assert.equal(env.PATH, `${brew}:/usr/bin:${local}:/bin`);
  // Nothing to add leaves the caller's object untouched.
  const unchanged = { PATH: "/usr/bin:/bin" };
  assert.equal(withUserBinDirs(unchanged, () => false, HOME), unchanged);
  assert.equal(withUserBinDirs(unchanged, () => false, HOME).PATH, "/usr/bin:/bin");
});

test("image analysis and workflow jobs find codex in the same places", () => {
  const source = { HOME, PATH: "/usr/bin:/bin" };
  const exists = (dir: string) => dir === "/opt/homebrew/bin";
  const analysis = analysisCodexEnvironment(source, { exists, home: HOME });
  const job = guiCodexEnvironment(source, exists, HOME);
  assert.equal(analysis.PATH, "/opt/homebrew/bin:/usr/bin:/bin");
  assert.equal(analysis.PATH, job.PATH);
  // The analysis child keeps its own quiet flags on top of the shared policy.
  assert.equal(analysis.RUST_LOG, "error");
  assert.equal(analysis.CODEX_LOCAL_CHANNEL_DISABLED, "1");
  assert.equal(job.CODEX_LOCAL_CHANNEL_DISABLED, undefined);
});
