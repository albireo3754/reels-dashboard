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
  const allowedButUnset = "LANG";
  assert.ok(!Object.hasOwn(env, allowedButUnset));
});

test("user install dirs are prepended once, in their own order, and only when they exist", () => {
  const [brew, local, ...rest] = userBinDirs(HOME);
  assert.equal(brew, "/opt/homebrew/bin");
  assert.equal(local, "/usr/local/bin");
  assert.ok(rest.includes(`${HOME}/.volta/bin`));
  const emptyEntry = "";
  const env = withUserBinDirs(
    { PATH: ["/usr/bin", local, emptyEntry, "/bin"].join(":") },
    (dir) => dir === brew || dir === local,
    HOME,
  );
  assert.equal(env.PATH, `${brew}:/usr/bin:${local}:/bin`);
  const nothingExists = () => false;
  const unchanged = { PATH: "/usr/bin:/bin" };
  assert.equal(withUserBinDirs(unchanged, nothingExists, HOME), unchanged);
  assert.equal(withUserBinDirs(unchanged, nothingExists, HOME).PATH, "/usr/bin:/bin");
});

test("image analysis and workflow jobs find codex in the same places", () => {
  const source = { HOME, PATH: "/usr/bin:/bin" };
  const exists = (dir: string) => dir === "/opt/homebrew/bin";
  const analysis = analysisCodexEnvironment(source, { exists, home: HOME });
  const job = guiCodexEnvironment(source, exists, HOME);
  assert.equal(analysis.PATH, "/opt/homebrew/bin:/usr/bin:/bin");
  assert.equal(analysis.PATH, job.PATH);
  const quietFlagsOfAnalysis = { RUST_LOG: "error", CODEX_LOCAL_CHANNEL_DISABLED: "1" };
  assert.partialDeepStrictEqual(analysis, quietFlagsOfAnalysis);
  assert.equal(job.CODEX_LOCAL_CHANNEL_DISABLED, undefined);
});
