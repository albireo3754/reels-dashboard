import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ApiKeySettings, officialApiKey } from "../../src/backend/credit/official-key";
import type { ApiKeyStatus } from "../../src/domain/credit/api-key";

const key = (letter: string) => "sk-proj-" + letter.repeat(40);
const claudeKey = (letter: string) => "sk-ant-api03-" + letter.repeat(40);
const saved = key("s"), fromEnv = key("e"), fromFile = key("f"), fromNamed = key("n");
/** An empty name turns the default file off, so a test never reads the key file of the person running it. */
const noFile = { REELS_API_CREDENTIALS_FILE: "" };

/** HOME is a temporary folder for the whole test: the default key file lives under it. */
async function fixture(run: (at: { root: string; stored: string; defaultFile: string; writeDefault(text: string, mode?: number): Promise<void> }) => Promise<void>) {
  const home = await mkdtemp(path.join(os.tmpdir(), "official-key-test-"));
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    assert.equal(os.homedir(), home);
    const root = path.join(home, "profile"), folder = path.join(home, ".config", "reels-dashboard");
    await mkdir(root, { mode: 0o700 });
    await mkdir(folder, { recursive: true });
    const defaultFile = path.join(folder, "meeting-credentials.env");
    await run({
      root, stored: path.join(root, "api-keys.json"), defaultFile,
      writeDefault: async (text, mode = 0o600) => { await writeFile(defaultFile, text); await chmod(defaultFile, mode); },
    });
  } finally {
    if (before === undefined) delete process.env.HOME; else process.env.HOME = before;
    await rm(home, { recursive: true, force: true });
  }
}
const openai = (keys: ApiKeyStatus[]) => keys.find((item) => item.provider === "openai")!;
const statusOf = async (root: string, env: NodeJS.ProcessEnv) => openai(await new ApiKeySettings(root, env).status());

test("a pasted key is saved for its owner only, used by the next lookup, replaced and deleted", async () => fixture(async ({ root, stored }) => {
  const settings = new ApiKeySettings(root, noFile);
  assert.deepEqual(openai(await settings.status()),
    { provider: "openai", active: { source: null, tail: "" }, stored: false, fallback: { source: null, tail: "" }, pinned: false });
  const first = await settings.save("openai", `  OPENAI_API_KEY="${saved}"\n`);
  assert.ok(first.ok);
  assert.deepEqual(openai(first.keys).active, { source: "settings", tail: "ssss" });
  assert.equal(await officialApiKey("openai", noFile, root), saved);
  assert.equal((await stat(stored)).mode & 0o777, 0o600);
  assert.ok((await settings.save("openai", key("r"))).ok);
  assert.equal(await officialApiKey("openai", noFile, root), key("r"));
  const removed = await settings.remove("openai");
  assert.ok(removed.ok);
  assert.deepEqual(openai(removed.keys).active, { source: null, tail: "" });
  assert.equal(await officialApiKey("openai", noFile, root), undefined);
  assert.deepEqual(await readdir(root), [], "the last key takes the file with it, and no temporary file stays");
}));

test("saving keeps the other provider and unknown fields, also when both are saved at once", async () => fixture(async ({ root, stored }) => {
  await writeFile(stored, JSON.stringify({ later: { a: 1 } }), { mode: 0o600 });
  const settings = new ApiKeySettings(root, noFile);
  await Promise.all([settings.save("openai", saved), settings.save("claude", claudeKey("c")), settings.save("openai", key("t"))]);
  assert.deepEqual(JSON.parse(await readFile(stored, "utf8")), { later: { a: 1 }, openai: key("t"), claude: claudeKey("c") });
  await settings.remove("openai");
  assert.deepEqual(JSON.parse(await readFile(stored, "utf8")), { later: { a: 1 }, claude: claudeKey("c") });
}));

test("a named file comes before the settings, the settings before the environment, the environment before the default file", async () =>
  fixture(async ({ root, writeDefault }) => {
    const named = path.join(root, "named.env");
    await writeFile(named, `OPENAI_API_KEY=${fromNamed}\n`, { mode: 0o600 });
    await writeDefault(`OPENAI_API_KEY=${fromFile}\nANTHROPIC_API_KEY=${claudeKey("f")}\n`);
    const everything = { OPENAI_API_KEY: fromEnv };
    assert.equal(await officialApiKey("openai", {}, root), fromFile);
    assert.equal(await officialApiKey("openai", everything, root), fromEnv);
    assert.ok((await new ApiKeySettings(root, {}).save("openai", saved)).ok);
    assert.equal(await officialApiKey("openai", {}, root), saved);
    assert.equal(await officialApiKey("openai", everything, root), saved);
    assert.equal(await officialApiKey("claude", everything, root), claudeKey("f"), "each provider is decided on its own");
    assert.equal(await officialApiKey("openai", { ...everything, REELS_API_CREDENTIALS_FILE: named }, root), fromNamed);
    assert.equal(await officialApiKey("openai", { ...everything, REELS_MEETING_CREDENTIALS_FILE: named }, root), fromNamed);
    assert.equal(await officialApiKey("openai", everything), fromEnv, "without a profile the settings are not read");
  }));

test("without a saved key every source answers as it did before the settings had one", async () => fixture(async ({ root, defaultFile, writeDefault }) => {
  const look = (env: NodeJS.ProcessEnv) => officialApiKey("openai", env, root);
  const proxy = "https://proxy.invalid/v1";
  assert.equal(await look({}), undefined);
  await writeDefault(`export OPENAI_API_KEY="${fromFile}" # note\n`);
  assert.equal(await look({ OPENAI_API_KEY: "" }), fromFile);
  assert.equal(await look({ OPENAI_API_KEY: "sk-other" }), undefined, "a bad variable does not fall through to the file");
  assert.equal(await look({ REELS_API_CREDENTIALS_FILE: path.join(root, "none.env"), OPENAI_API_KEY: fromEnv }), undefined);
  assert.equal(await look(noFile), undefined);
  assert.equal(await look({ ...noFile, OPENAI_API_KEY: fromEnv }), fromEnv);
  assert.equal(await look({ OPENAI_BASE_URL: proxy }), undefined);
  assert.equal(await look({ OPENAI_BASE_URL: "https://api.openai.com/v1/" }), fromFile);
  await writeDefault(`OPENAI_API_KEY=${fromEnv}\nOPENAI_API_KEY=${fromFile}\n`);
  assert.equal(await look({}), fromFile, "the last line of a repeated name");
  await rm(defaultFile);
  await writeFile(path.join(root, "real.env"), `OPENAI_API_KEY=${fromFile}\n`, { mode: 0o600 });
  await symlink(path.join(root, "real.env"), defaultFile);
  assert.equal(await look({}), undefined);
}));

test("the status names the source calls use, why a source is not used, and what is left after a delete", async () =>
  fixture(async ({ root, writeDefault }) => {
    const read = async (env: NodeJS.ProcessEnv) => (await statusOf(root, env)).active;
    const file = "OPENAI_API_KEY=" + fromFile;
    await writeDefault(file);
    assert.deepEqual(await read({}), { source: "file", tail: "ffff" });
    assert.deepEqual(await read({ OPENAI_API_KEY: fromEnv }), { source: "env", tail: "eeee" });
    assert.deepEqual(await read({ OPENAI_API_KEY: "sk-proj-short1" }), { source: "env", tail: "" }, "a short key shows no part of itself");
    assert.deepEqual(await read({ OPENAI_API_KEY: "sk-ant-oat01-x" }), { source: "env", tail: "", block: "format" });
    assert.deepEqual(await read({ OPENAI_API_KEY: fromEnv, OPENAI_BASE_URL: "https://proxy.invalid" }), { source: "env", tail: "", block: "unofficial-address" });
    await writeDefault(file, 0o644);
    assert.deepEqual(await read({}), { source: "file", tail: "", block: "unsafe-file" });
    await writeDefault(file);
    const settings = new ApiKeySettings(root, {});
    const result = await settings.save("openai", saved);
    assert.ok(result.ok);
    assert.deepEqual(openai(result.keys), {
      provider: "openai", active: { source: "settings", tail: "ssss" }, stored: true, fallback: { source: "file", tail: "ffff" }, pinned: false,
    });
    const { fallback } = openai(result.keys);
    const after = await settings.remove("openai");
    assert.ok(after.ok);
    assert.deepEqual(openai(after.keys).active, fallback);
    for (const env of [{}, { OPENAI_API_KEY: fromEnv }, noFile])
      assert.equal((await read(env)).tail, (await officialApiKey("openai", env, root))?.slice(-4) ?? "");
  }));

test("no answer carries a key, and the person's own key file keeps its bytes", async () => fixture(async ({ root, defaultFile, writeDefault }) => {
  const text = `# mine\nOPENAI_API_KEY=${fromFile}\nOTHER=1\n`;
  await writeDefault(text);
  const settings = new ApiKeySettings(root, { ANTHROPIC_API_KEY: claudeKey("e") });
  const answers = [
    await settings.status(), await settings.save("openai", saved), await settings.save("openai", saved + " x"),
    await settings.save("claude", saved), await settings.remove("openai"),
  ];
  assert.doesNotMatch(JSON.stringify(answers), /sk-proj|sk-ant|s{5}|f{5}|e{5}/);
  assert.equal(await readFile(defaultFile, "utf8"), text);
}));

test("a key in the wrong format is not saved and the saved file keeps its bytes", async () => fixture(async ({ root, stored }) => {
  const settings = new ApiKeySettings(root, noFile);
  await settings.save("openai", saved);
  const before = await readFile(stored, "utf8");
  for (const [text, issue] of [["", "empty"], [claudeKey("c"), "other-provider"], [saved + "\n" + saved, "whitespace"], ["sk-proj-abc", "cut"]])
    assert.deepEqual(await settings.save("openai", text!), { ok: false, issue });
  assert.equal(await readFile(stored, "utf8"), before);
}));

test("a saved file that cannot be trusted stops the lookup; saving again replaces it, deleting removes it", async () => fixture(async ({ root, stored }) => {
  const env = { ...noFile, OPENAI_API_KEY: fromEnv }, elsewhere = path.join(root, "elsewhere.json");
  const good = JSON.stringify({ openai: saved });
  const spoil: Record<string, () => Promise<unknown>> = {
    "readable by others": async () => { await writeFile(stored, good); await chmod(stored, 0o644); },
    "a symbolic link": async () => { await writeFile(elsewhere, good, { mode: 0o600 }); await symlink(elsewhere, stored); },
    "broken JSON": () => writeFile(stored, "{", { mode: 0o600 }),
    "not an object": () => writeFile(stored, "[]", { mode: 0o600 }),
  };
  for (const [name, make] of Object.entries(spoil))
    for (const act of ["save", "remove"] as const) {
      await rm(stored, { force: true });
      await make();
      assert.equal(await officialApiKey("openai", env, root), undefined, name);
      const status = await statusOf(root, env);
      assert.deepEqual([status.active, status.stored, status.fallback],
        [{ source: "settings", tail: "", block: "stored-unreadable" }, true, { source: "env", tail: "eeee" }], name);
      const settings = new ApiKeySettings(root, env);
      assert.ok((act === "save" ? await settings.save("openai", key("r")) : await settings.remove("openai")).ok, name);
      assert.equal(await officialApiKey("openai", env, root), act === "save" ? key("r") : fromEnv, name);
      if (act === "save") assert.ok((await lstat(stored)).isFile(), name);
    }
  assert.equal(await readFile(elsewhere, "utf8"), good, "the file behind the link is left alone");
}));

test("a saved value that is not a key stops the lookup for that provider only", async () => fixture(async ({ root, stored }) => {
  const env = { ...noFile, OPENAI_API_KEY: fromEnv, ANTHROPIC_API_KEY: claudeKey("e") };
  for (const value of ["", null, 1, "sk-other"]) {
    await writeFile(stored, JSON.stringify({ openai: value }), { mode: 0o600 });
    assert.equal(await officialApiKey("openai", env, root), undefined);
    assert.deepEqual((await statusOf(root, env)).active, { source: "settings", tail: "", block: "format" });
    assert.equal(await officialApiKey("claude", env, root), claudeKey("e"));
  }
}));

test("a proxy address stops the saved key too", async () => fixture(async ({ root }) => {
  const env = { ...noFile, OPENAI_BASE_URL: "https://proxy.invalid/v1" };
  assert.ok((await new ApiKeySettings(root, env).save("openai", saved)).ok);
  assert.equal(await officialApiKey("openai", env, root), undefined);
  assert.deepEqual((await statusOf(root, env)).active, { source: "settings", tail: "", block: "unofficial-address" });
  assert.equal(await officialApiKey("openai", noFile, root), saved);
}));

test("with a named file nothing is saved, and a missing one is not replaced by the saved key", async () => fixture(async ({ root, stored }) => {
  await new ApiKeySettings(root, noFile).save("openai", saved);
  const before = await readFile(stored, "utf8");
  for (const name of [path.join(root, "none.env"), "relative.env"]) {
    const env = { REELS_API_CREDENTIALS_FILE: name, OPENAI_API_KEY: fromEnv };
    const settings = new ApiKeySettings(root, env);
    assert.equal(await officialApiKey("openai", env, root), undefined);
    const status = openai(await settings.status());
    assert.deepEqual([status.active, status.pinned, status.stored], [{ source: "file", tail: "", block: "missing-file" }, true, true]);
    assert.deepEqual(await settings.save("openai", key("r")), { ok: false, issue: "pinned" });
  }
  assert.equal(await readFile(stored, "utf8"), before);
  assert.ok((await new ApiKeySettings(root, { REELS_API_CREDENTIALS_FILE: "/none.env" }).remove("openai")).ok, "a saved key can still be deleted");
  await assert.rejects(stat(stored), /ENOENT/);
}));

test("a profile folder others can write to is refused and the saved key stays", async () => fixture(async ({ root }) => {
  const settings = new ApiKeySettings(root, noFile);
  await settings.save("openai", saved);
  await chmod(root, 0o770);
  assert.deepEqual(await settings.save("openai", key("r")), { ok: false, issue: "not-saved" });
  assert.deepEqual(await settings.remove("openai"), { ok: false, issue: "not-saved" });
  await chmod(root, 0o700);
  assert.equal(await officialApiKey("openai", noFile, root), saved);
  assert.ok((await settings.save("openai", key("r"))).ok, "a failure does not hold up the next save");
}));
