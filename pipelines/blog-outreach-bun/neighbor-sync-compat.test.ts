// neighbor-sync through the CLI: saved Aside outputs (--from-file) against fresh databases, with fixed
// expected stdout, exit code and stored statuses. They were first matched against neighbor_sync.py; the
// expectations are now this port's own.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openDb } from "./bun-sqlite";
import * as outreach from "./outreach";

const here = import.meta.dir;

let root: string;
beforeEach(() => (root = mkdtempSync(path.join(tmpdir(), "outreach-sync-cli-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function database(name: string) {
  const file = path.join(root, name, "outreach.sqlite");
  const db = openDb(file);
  // The port also checks the logged-in account against this; neighbor_sync.py ignores it.
  writeFileSync(path.join(root, name, "workflow-config.json"), JSON.stringify({ naverBlogId: "example_owner" }));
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
function run(file: string, args: string[]) {
  const env = { ...process.env, REELS_OUTREACH_DB: file, REELS_USER_DATA: path.dirname(file) };
  const result = spawnSync(process.execPath, [path.join(here, "cli.ts"), "neighbor-sync", ...args], { env, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout.split(root).join("<root>"), stderr: result.stderr };
}
const stored = (file: string) => (statuses(file) as { blog_id: string; neighbor_status: string }[]).map((row) => `${row.blog_id}:${row.neighbor_status}`).join(" ");

const line = (data: Record<string, unknown>) => JSON.stringify(data);
const outputs: [string, string][] = [
  ["complete", "도구 로그\n" + line({ mutual: ["a_mutual", "b_req", "g_new"], requested: ["c_req", "h_new", "g_new"], account: "example_owner", mutual_total_shown: 3, requested_total_shown: 3, complete: true, note: "끝까지 읽음 ✅" }) + "\x1b[0m\n"],
  ["incomplete", line({ mutual: ["b_req"], requested: ["x_new"], complete: false, note: null })],
  ["count mismatch", line({ mutual: ["a_mutual"], requested: [], mutual_total_shown: 40, complete: true, note: "목록 일부" })],
  ["no list line", "Aside가 로그인 화면에서 멈춤"],
  ["bad id", line({ mutual: ["a mutual"], requested: [] })],
  ["missing requested", line({ mutual: [] })],
];

type Expected = [status: number, stdout: string, statuses: string];
// [dry run, stored]
const expected: Record<string, [Expected, Expected]> = {
  "complete": [[0, "{\"ok\": true, \"dry_run\": true, \"complete\": true, \"seen\": {\"mutual\": 3, \"requested\": 2}, \"changes\": {\"mutual\": 2, \"requested\": 1, \"none\": 1}, \"to_none\": [\"f_mutual\"], \"to_requested\": [\"h_new\"], \"note\": \"끝까지 읽음 ✅\", \"unverified\": [], \"to_mutual\": [\"b_req\", \"g_new\"], \"checks\": {\"account\": \"ok\", \"mutual_total_shown\": 3, \"mutual_read\": 3, \"requested_total_shown\": 3, \"requested_read\": 3, \"requested_total\": 3, \"requested_total_source\": \"shown\"}}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"], [0, "{\"ok\": true, \"dry_run\": false, \"complete\": true, \"seen\": {\"mutual\": 3, \"requested\": 2}, \"changes\": {\"mutual\": 2, \"requested\": 1, \"none\": 1}, \"to_none\": [\"f_mutual\"], \"to_requested\": [\"h_new\"], \"note\": \"끝까지 읽음 ✅\", \"unverified\": [], \"to_mutual\": [\"b_req\", \"g_new\"], \"checks\": {\"account\": \"ok\", \"mutual_total_shown\": 3, \"mutual_read\": 3, \"requested_total_shown\": 3, \"requested_read\": 3, \"requested_total\": 3, \"requested_total_source\": \"shown\"}}\n", "a_mutual:mutual b_req:mutual c_req:requested d_none:none f_mutual:none g_new:mutual h_new:requested"]],
  "incomplete": [[0, "{\"ok\": true, \"dry_run\": true, \"complete\": false, \"seen\": {\"mutual\": 1, \"requested\": 1}, \"changes\": {\"mutual\": 1, \"requested\": 1, \"none\": 0}, \"to_none\": [], \"to_requested\": [\"x_new\"], \"note\": \"None\", \"unverified\": [\"complete\", \"account\", \"mutual_total\", \"requested_total\"], \"to_mutual\": [\"b_req\"], \"checks\": {\"account\": \"missing\", \"mutual_total_shown\": null, \"mutual_read\": 1, \"requested_total_shown\": null, \"requested_read\": 1, \"requested_total\": null, \"requested_total_source\": null}}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"], [0, "{\"ok\": true, \"dry_run\": false, \"complete\": false, \"seen\": {\"mutual\": 1, \"requested\": 1}, \"changes\": {\"mutual\": 1, \"requested\": 1, \"none\": 0}, \"to_none\": [], \"to_requested\": [\"x_new\"], \"note\": \"None\", \"unverified\": [\"complete\", \"account\", \"mutual_total\", \"requested_total\"], \"to_mutual\": [\"b_req\"], \"checks\": {\"account\": \"missing\", \"mutual_total_shown\": null, \"mutual_read\": 1, \"requested_total_shown\": null, \"requested_read\": 1, \"requested_total\": null, \"requested_total_source\": null}}\n", "a_mutual:mutual b_req:mutual c_req:requested d_none:none f_mutual:mutual x_new:requested"]],
  "count mismatch": [[0, "{\"ok\": true, \"dry_run\": true, \"complete\": false, \"seen\": {\"mutual\": 1, \"requested\": 0}, \"changes\": {\"mutual\": 0, \"requested\": 0, \"none\": 0}, \"to_none\": [], \"to_requested\": [], \"note\": \"목록 일부\", \"unverified\": [\"account\", \"mutual_total\", \"requested_total\"], \"to_mutual\": [], \"checks\": {\"account\": \"missing\", \"mutual_total_shown\": 40, \"mutual_read\": 1, \"requested_total_shown\": null, \"requested_read\": 0, \"requested_total\": null, \"requested_total_source\": null}}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"], [0, "{\"ok\": true, \"dry_run\": false, \"complete\": false, \"seen\": {\"mutual\": 1, \"requested\": 0}, \"changes\": {\"mutual\": 0, \"requested\": 0, \"none\": 0}, \"to_none\": [], \"to_requested\": [], \"note\": \"목록 일부\", \"unverified\": [\"account\", \"mutual_total\", \"requested_total\"], \"to_mutual\": [], \"checks\": {\"account\": \"missing\", \"mutual_total_shown\": 40, \"mutual_read\": 1, \"requested_total_shown\": null, \"requested_read\": 0, \"requested_total\": null, \"requested_total_source\": null}}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"]],
  "no list line": [[1, "{\"ok\": false, \"error\": \"IndexError: list index out of range\"}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"], [1, "{\"ok\": false, \"error\": \"IndexError: list index out of range\"}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"]],
  "bad id": [[1, "{\"ok\": false, \"error\": \"ValueError: bad mutual\"}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"], [1, "{\"ok\": false, \"error\": \"ValueError: bad mutual\"}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"]],
  "missing requested": [[1, "{\"ok\": false, \"error\": \"ValueError: bad requested\"}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"], [1, "{\"ok\": false, \"error\": \"ValueError: bad requested\"}\n", "a_mutual:mutual b_req:requested c_req:requested d_none:none f_mutual:mutual"]],
};

for (const [name, text] of outputs)
  test(`neighbor-sync reads a ${name} output`, () => {
    const input = path.join(root, "aside.txt");
    writeFileSync(input, text);
    [true, false].forEach((dry, index) => {
      const db = database(`db-${dry}`);
      const result = run(db, dry ? ["--dry-run", "--from-file", input] : ["--from-file", input]);
      expect(result.stderr).toBe("");
      expect([result.status, result.stdout, stored(db)]).toEqual(expected[name][index]);
    });
  });

test("a missing input file is one error line", () => {
  const result = run(database("db"), ["--from-file", path.join(root, "nope.txt")]);
  expect([result.status, result.stdout]).toEqual([1, "{\"ok\": false, \"error\": \"FileNotFoundError: [Errno 2] No such file or directory: '<root>/nope.txt'\"}\n"]);
});
