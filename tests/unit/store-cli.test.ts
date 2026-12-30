import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { run } from "../../src/agent/cli/run";
import { closeProfileStores, storeFileOf, UnifiedStore } from "../../src/backend/storage/unified-store";

async function profile(t: TestContext) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-store-cli-")));
  t.after(async () => {
    closeProfileStores();
    await rm(root, { recursive: true, force: true });
  });
  return root;
}
const createStore = (root: string) => UnifiedStore.open(storeFileOf(root), { create: true }).close();
async function store(root: string, ...args: string[]) {
  let stdout = "";
  const code = await run(["store", ...args], {
    stdin: () => Readable.from([]),
    stdout: (text) => (stdout += text),
    stderr: () => {},
    env: { REELS_USER_DATA: root },
    cwd: () => root,
  });
  const { data, error } = JSON.parse(stdout);
  return { code, data, error };
}

test("without a store, link-run and verify lead to the dry run and never to --apply", async (t) => {
  const root = await profile(t);
  for (const args of [["link-run", "run", "card"], ["migrate", "--verify", "--workflow-data", path.join(root, "none")]]) {
    const { code, error } = await store(root, ...args);
    assert.equal(code, 2);
    assert.equal(error.code, "STORE_MISSING");
    assert.deepEqual(error.next, ["reels store migrate --dry-run"]);
    assert.doesNotMatch(JSON.stringify(error), /--apply/);
  }
});

test("a damaged store or one from a newer app is unreadable, not a CLI bug", async (t) => {
  for (const make of [
    (root: string) => writeFile(storeFileOf(root), "not a database, however long this text gets ".repeat(40)),
    (root: string) => {
      createStore(root);
      const db = new DatabaseSync(storeFileOf(root));
      db.exec("PRAGMA user_version = 999");
      db.close();
    },
  ]) {
    const root = await profile(t);
    await make(root);
    const before = await readFile(storeFileOf(root));
    for (const [args, writeOutcome] of [[["status"], "none"], [["link-run", "run", "card"], "not_applied"]] as const) {
      const { code, error } = await store(root, ...args);
      assert.equal(error.code, "STORE_UNREADABLE", args[0]);
      assert.equal(code, 11);
      assert.equal(error.retry, "no");
      assert.equal(error.writeOutcome, writeOutcome);
      assert.match(error.hint, /update the CLI/);
    }
    assert.deepEqual(await readFile(storeFileOf(root)), before);
  }
});

test("link-run keeps the code of what it did not find and says where the ids are", async (t) => {
  const root = await profile(t);
  createStore(root);
  const noRun = await store(root, "link-run", "run", "card");
  assert.equal(noRun.code, 2);
  assert.equal(noRun.error.code, "RUN_NOT_FOUND");
  assert.equal(noRun.error.retry, "fix_input");
  assert.deepEqual(noRun.error.next, ["reels store status"]);

  const open = UnifiedStore.open(storeFileOf(root));
  open.db.exec(`INSERT INTO workflow_runs(id, origin, title, status, stage, workspace, created_at, updated_at)
    VALUES('run', 'migration', 'Sample', 'waiting', 'draft', '/abs/sample', '2026-11-16T00:00:00.000Z', '2026-11-16T00:00:00.000Z')`);
  open.close();
  const noCard = await store(root, "link-run", "run", "card");
  assert.equal(noCard.code, 2);
  assert.equal(noCard.error.code, "PROJECT_NOT_FOUND");
  assert.deepEqual(noCard.error.next, ["reels prepare-media --list"]);
  assert.equal((await store(root, "status")).data.counts.runsUnlinked, 1);
  const unlinked = await store(root, "relabel-run", "run", "rosy-blog");
  assert.deepEqual([unlinked.code, unlinked.error.code, unlinked.error.writeOutcome], [2, "RUN_UNLINKED", "not_applied"]);
  const unknownTarget = await store(root, "relabel-run", "run", "blog");
  assert.deepEqual([unknownTarget.code, unknownTarget.error.code], [2, "INVALID_TARGET"]);
});

test("a store another process is writing asks to wait", async (t) => {
  const root = await profile(t);
  createStore(root);
  const writer = new DatabaseSync(storeFileOf(root));
  writer.exec("BEGIN IMMEDIATE");
  try {
    const { code, error } = await store(root, "link-run", "run", "card");
    assert.equal(error.code, "STORE_BUSY");
    assert.equal(code, 6);
    assert.equal(error.retry, "wait");
    assert.equal(error.writeOutcome, "not_applied");
  } finally {
    writer.exec("ROLLBACK");
    writer.close();
  }
});
