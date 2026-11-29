// Python ↔ Bun equivalence of neighbor-sync: neighbor_sync.py and this port read the same saved Aside
// output (--from-file) into copies of the same database; stdout, exit code and the stored statuses match.
// Skipped when neighbor_sync.py or the Python runtime is missing (REELS_TEST_WORKFLOW_DIR, REELS_TEST_PYTHON).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "./bun-sqlite";
import * as outreach from "./outreach";

const workflowDir = process.env.REELS_TEST_WORKFLOW_DIR || path.join(homedir(), "OpenBot/Shared/blog-outreach");
const python = process.env.REELS_TEST_PYTHON || path.join(homedir(), ".local/share/automation-python/runtime/bin/python3");
const script = path.join(workflowDir, "neighbor_sync.py");
const available = existsSync(python) && existsSync(script);
const here = import.meta.dir;

let root: string;
beforeEach(() => (root = mkdtempSync(path.join(tmpdir(), "outreach-sync-equal-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function database(name: string) {
  const file = path.join(root, name, "outreach.sqlite");
  const db = openDb(file);
  for (const [blog, status] of [["a_mutual", "mutual"], ["b_req", "requested"], ["c_req", "requested"], ["d_none", "none"], ["f_mutual", "mutual"]]) outreach.setNeighbor(db, blog, status);
  db.close();
  return file;
}
function statuses(file: string) {
  const db = openDb(file);
  try {
    return db.all("SELECT blog_id, neighbor_status FROM blogs ORDER BY blog_id");
  } finally {
    db.close();
  }
}
function run(runtime: "py" | "bun", file: string, args: string[]) {
  const env = { ...process.env, REELS_OUTREACH_DB: file, REELS_USER_DATA: path.dirname(file), PYTHONDONTWRITEBYTECODE: "1" };
  const command = runtime === "py" ? [python, "-B", script, ...args] : [process.execPath, path.join(here, "cli.ts"), "neighbor-sync", ...args];
  const result = spawnSync(command[0], command.slice(1), { env, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout.split(root).join("<root>"), stderr: result.stderr };
}

const line = (data: Record<string, unknown>) => JSON.stringify(data);
const outputs: [string, string][] = [
  ["complete", "도구 로그\n" + line({ mutual: ["a_mutual", "b_req", "g_new"], requested: ["c_req", "h_new", "g_new"], mutual_total_shown: 3, complete: true, note: "끝까지 읽음 ✅" }) + "\x1b[0m\n"],
  ["incomplete", line({ mutual: ["b_req"], requested: ["x_new"], complete: false, note: null })],
  ["count mismatch", line({ mutual: ["a_mutual"], requested: [], mutual_total_shown: 40, complete: true, note: "목록 일부" })],
  ["no list line", "Aside가 로그인 화면에서 멈춤"],
  ["bad id", line({ mutual: ["a mutual"], requested: [] })],
  ["missing requested", line({ mutual: [] })],
];

for (const [name, text] of outputs)
  test.skipIf(!available)(`neighbor-sync reads a ${name} output like neighbor_sync.py`, () => {
    const input = path.join(root, "aside.txt");
    writeFileSync(input, text);
    for (const dry of [true, false]) {
      const args = dry ? ["--dry-run", "--from-file", input] : ["--from-file", input];
      const [pyDb, bunDb] = [database(`py-${dry}`), database(`bun-${dry}`)];
      const fromPython = run("py", pyDb, args);
      const fromBun = run("bun", bunDb, args);
      expect(fromPython.stderr).toBe("");
      expect(fromBun).toEqual(fromPython);
      expect(statuses(bunDb)).toEqual(statuses(pyDb));
    }
  });

test.skipIf(!available)("a missing input file is the same error line", () => {
  const file = database("db");
  const args = ["--from-file", path.join(root, "nope.txt")];
  expect(run("bun", file, args)).toEqual(run("py", file, args));
});
