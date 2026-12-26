import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const script = (name: string) => new URL("../../scripts/" + name, import.meta.url);
const { checkArchitecture } = await import(script("check-architecture.mjs").href);
const rules = await import(script("architecture-rules.mjs").href);
const table = JSON.parse(readFileSync(script("architecture-moves.json"), "utf8"));

type Files = Record<string, string>;
function withFiles<T>(files: Files, use: (root: string) => T): T {
  const root = mkdtempSync(path.join(tmpdir(), "architecture-"));
  try {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    return use(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const allRulesWithoutRepositoryExceptions = {
  ...rules,
  enforced: { cycles: true, sealed: true },
  temporaryPlaces: {},
  globalExceptions: [],
  loadExceptions: [],
  pathText: { ...rules.pathText, files: [] },
};
const check = (files: Files, { rules: changed = {}, baseline = {}, moves = {} } = {}): string[] =>
  withFiles(files, (root) => checkArchitecture({ root, rules: { ...allRulesWithoutRepositoryExceptions, ...changed }, baseline, moves }));

function assertOnlyFailure(failures: string[], file: string, ...messageParts: RegExp[]) {
  assert.equal(failures.length, 1, failures.join("\n") || "expected one failure");
  assert.ok(failures[0].startsWith(file), failures[0]);
  for (const part of messageParts) assert.match(failures[0], part);
}
const guide = /read "어디에 두나" in docs\/agent-workflow\.md/;

test("a repository that follows the rules passes", () => {
  assert.deepEqual(check({
    "src/shared/lib/format.ts": "export const format = 1;",
    "src/shared/node/fs.ts": 'import "node:fs";\nimport { format } from "../lib/format";\nexport const fs = format;',
    "src/domain/content/project.ts": 'import { z } from "zod";\nexport const project = z;',
    "src/engine/render/main.ts": 'export { project } from "../../domain/content/project";',
    "src/backend/content/library.ts": 'import { fs } from "../../shared/node/fs";\nexport const library = fs;',
    "src/middleware/ipc/contract.ts": 'export type { project } from "../../domain/content/project";',
    "src/middleware/http/http.ts": 'export { library } from "../../backend/content/library";',
    "src/agent/tools/index.ts": 'export * from "../../middleware/http/http";',
    "src/frontend/ui/button.tsx": 'import { useState } from "react";\nexport const button = useState;',
    "src/frontend/features/card/index.ts": 'export { button } from "../../ui/button";\nexport type * from "../../../middleware/ipc/contract";',
    "src/frontend/main.tsx": 'import "./features/card";\ndocument.title = "x";',
    "src/desktop/main.ts": 'import { app } from "electron";\nimport "../agent/tools";\nimport "./ipc/register";\napp.quit();',
    "src/desktop/ipc/register.ts": 'import { ipcMain } from "electron";\nipcMain.handle("a", () => 1);',
    "scripts/tool.mjs": 'import "../src/backend/content/library.ts";',
  }), []);
});

test("a file outside every layer fails", () => {
  assertOnlyFailure(check({ "src/shared/contracts.ts": "" }), "src/shared/contracts.ts", /no layer owns this place/, /src\/domain/, guide);
  assertOnlyFailure(check({ "src/renderer/App.tsx": "" }), "src/renderer/App.tsx", /no layer owns this place/);
  assertOnlyFailure(check({ "src/frontend/widgets/a.ts": "" }), "src/frontend/widgets/a.ts", /no layer owns this place/);
});

test("domain folders use the listed names only", () => {
  assertOnlyFailure(check({ "src/backend/misc/a.ts": "" }), "src/backend/misc/a.ts", /"misc" is not a domain folder of src\/backend/, /architecture-rules\.mjs/);
  assertOnlyFailure(check({ "src/domain/storage/a.ts": "" }), "src/domain/storage/a.ts", /"storage" is not a domain folder/);
  assertOnlyFailure(check({ "src/domain/blog.ts": "" }), "src/domain/blog.ts", /is not a domain folder/);
  assertOnlyFailure(check({ "src/desktop/ipc/misc.ts": "" }), "src/desktop/ipc/misc.ts", /is not a domain folder/);
  assert.deepEqual(check({ "src/backend/storage/a.ts": "", "src/desktop/ipc/blog.ts": "", "src/desktop/ipc/register.ts": "" }), []);
});

test("desktop holds only the listed files and folders", () => {
  for (const file of ["src/desktop/new-publisher.ts", "src/desktop/misc/a.ts"])
    assertOnlyFailure(check({ [file]: 'import "node:fs";' }), file, /src\/desktop holds only main\.ts, /, guide);
  assert.deepEqual(check({ "src/desktop/main.ts": "", "src/desktop/preload.ts": "", "src/desktop/runtime-paths.ts": "", "src/desktop/services.ts": "", "src/desktop/windows/a.ts": "", "src/desktop/lifecycle/a.ts": "" }), []);
});

test("a layer imports only the layers below it, types included", () => {
  const cases: [string, string, string][] = [
    ["src/shared/lib/a.ts", "src/shared/node/b.ts", 'import "../node/b";'],
    ["src/domain/blog/a.ts", "src/backend/blog/b.ts", 'import type { B } from "../../backend/blog/b";'],
    ["src/engine/gif/a.ts", "src/backend/blog/b.ts", 'export * from "../../backend/blog/b";'],
    ["src/backend/blog/a.ts", "src/middleware/http/b.ts", 'type B = import("../../middleware/http/b").B;'],
    ["src/middleware/ipc/a.ts", "src/backend/blog/b.ts", 'import "../../backend/blog/b";'],
    ["src/middleware/http/a.ts", "src/agent/mcp/b.ts", 'await import("../../agent/mcp/b");'],
    ["src/agent/mcp/a.ts", "src/middleware/ipc/b.ts", 'import "../../middleware/ipc/b";'],
    ["src/agent/mcp/a.ts", "src/desktop/main.ts", 'import "../../desktop/main";'],
    ["src/frontend/ui/a.ts", "src/backend/blog/b.ts", 'import "../../backend/blog/b";'],
    ["src/desktop/main.ts", "src/frontend/ui/b.ts", 'import "../frontend/ui/b";'],
    ["src/desktop/preload.ts", "src/desktop/main.ts", 'import "./main";'],
  ];
  for (const [from, to, text] of cases)
    assertOnlyFailure(check({ [from]: text, [to]: "export type B = 1;" }), from, new RegExp("does not import " + to), /may import /, guide);
});

test("frontend folders keep their order, and features and screens stay apart", () => {
  const b = "export const b = 1;";
  assertOnlyFailure(check({ "src/frontend/ui/a.ts": 'import "../features/card";', "src/frontend/features/card/index.ts": b }), "src/frontend/ui/a.ts", /above it/, /features ← screens ← shell/, guide);
  assertOnlyFailure(check({ "src/frontend/screens/photos/a.ts": 'import "../../shell/b";', "src/frontend/shell/b.ts": b }), "src/frontend/screens/photos/a.ts", /above it/);
  assertOnlyFailure(check({ "src/frontend/features/card/a.ts": 'import "../blog";', "src/frontend/features/blog/index.ts": b }), "src/frontend/features/card/a.ts", /do not import each other/, /one level up/, guide);
  assertOnlyFailure(check({ "src/frontend/screens/photos/a.ts": 'import "../editor/b";', "src/frontend/screens/editor/b.ts": b }), "src/frontend/screens/photos/a.ts", /do not import each other/);
  assert.deepEqual(check({ "src/frontend/screens/photos/a.ts": 'import "../pages";', "src/frontend/screens/pages.ts": b }), []);
});

test("a package outside the layer's list fails", () => {
  assertOnlyFailure(check({ "src/domain/blog/a.ts": 'import "node:fs";' }), "src/domain/blog/a.ts", /does not use "node:fs"/, /It may use zod, yaml/, guide);
  assertOnlyFailure(check({ "src/domain/blog/a.ts": 'import "fs";' }), "src/domain/blog/a.ts", /does not use "node:fs"/);
  assertOnlyFailure(check({ "src/backend/blog/a.ts": 'import "electron";' }), "src/backend/blog/a.ts", /does not use "electron"/);
  assertOnlyFailure(check({ "src/middleware/ipc/a.ts": 'import "zod";' }), "src/middleware/ipc/a.ts", /no package/);
  assertOnlyFailure(check({ "src/agent/cli/a.ts": 'import "@playwright/test";' }), "src/agent/cli/a.ts", /@playwright\/test/);
  assertOnlyFailure(check({ "src/engine/gif/a.ts": 'import "../../../packages/briefing/model";', "packages/briefing/model.ts": "" }), "src/engine/gif/a.ts", /packages\/briefing\/model/);
  assert.deepEqual(check({
    "src/agent/batch/a.ts": 'import "@playwright/test";',
    "src/middleware/observability/a.ts": 'import "@opentelemetry/api";',
    "src/backend/briefing/a.ts": 'import "../../../packages/briefing/model";',
    "packages/briefing/model.ts": "",
  }), []);
});

test("src does not reach outside, and scripts and pipelines use only the inner layers", () => {
  assertOnlyFailure(check({ "src/agent/cli/a.ts": 'import "../../../scripts/b.mjs";', "scripts/b.mjs": "" }), "src/agent/cli/a.ts", /src does not import scripts\/b\.mjs/, /Move the shared code into src/);
  assertOnlyFailure(check({ "scripts/a.ts": 'import "../src/middleware/http/b";', "src/middleware/http/b.ts": "" }), "scripts/a.ts", /scripts may use only .*agent\/batch/, guide);
  assertOnlyFailure(check({ "pipelines/p/a.ts": 'import "../../src/frontend/ui/b.js";', "src/frontend/ui/b.ts": "" }), "pipelines/p/a.ts", /pipelines may use only/);
  assertOnlyFailure(check({ "scripts/a.mjs": "await tsImport('../src/agent/cli/b.ts', import.meta.url);", "src/agent/cli/b.ts": "" }), "scripts/a.mjs", /scripts may use only/);
  assert.deepEqual(check({ "scripts/a.ts": 'import "../src/agent/evals/b";', "src/agent/evals/b.ts": "", "tools/t/a.ts": 'import "../../src/frontend/ui/c";', "src/frontend/ui/c.ts": "" }), []);
});

test("globals of another platform fail, names of properties and local bindings do not", () => {
  assertOnlyFailure(check({ "src/domain/blog/a.ts": "export const a = process.cwd();" }), "src/domain/blog/a.ts", /does not use the global "process"/, /Pass the value in/, guide);
  assertOnlyFailure(check({ "src/shared/lib/a.ts": "export const a = globalThis.localStorage;" }), "src/shared/lib/a.ts", /"localStorage"/);
  assertOnlyFailure(check({ "src/frontend/ui/a.ts": 'export const a = { b: Buffer.from("") };' }), "src/frontend/ui/a.ts", /"Buffer"/);
  assertOnlyFailure(check({ "src/backend/blog/a.ts": "export const a = { document };" }), "src/backend/blog/a.ts", /"document"/);
  assert.deepEqual(check({
    "src/domain/blog/a.ts": "export interface A { document: string }\nexport const a = (x: A) => ({ document: x.document, window: 1 });",
    "src/backend/blog/a.ts": 'import { document } from "./b";\nexport const a = document;\nexport const c = ({ window }: { window: 1 }) => window;',
    "src/backend/blog/b.ts": "export function document() { return document; }",
    "src/frontend/ui/a.ts": "export const a = window.document;",
  }), []);
  const globalExceptions = [{ file: "domain/blog/a.ts", name: "window", reason: "fixture" }];
  assert.deepEqual(check({ "src/domain/blog/a.ts": "export const a = window;" }, { rules: { globalExceptions } }), []);
  assertOnlyFailure(check({ "src/domain/blog/a.ts": "" }, { rules: { globalExceptions } }), "scripts/architecture-rules.mjs", /no longer uses "window"/, /Delete the exception/);
});

test("ipcMain stays in one file, however it is reached", () => {
  for (const text of [
    'import { ipcMain } from "electron";',
    'import { ipcMain as m } from "electron";',
    'import { ipcMain } from "electron/main";',
    'import * as e from "electron";\ne.ipcMain.handle("a", () => 1);',
    'import e from "electron";\ne["ipcMain"].handle("a", () => 1);',
    'const { ipcMain: m } = await import("electron");',
    'export { ipcMain } from "electron";',
  ])
    for (const file of ["src/desktop/windows/a.ts", "src/desktop/main.ts"])
      assertOnlyFailure(check({ [file]: text }), file, /ipcMain is used only in src\/desktop\/ipc\/register\.ts/, /Register the channel there/);
  assert.deepEqual(check({ "src/desktop/windows/a.ts": '// ipcMain is in register.ts\nexport const a = "ipcMain";' }), []);
});

test("src loads modules only by a path the check can read", () => {
  const b = { "src/backend/content/b.ts": "" };
  for (const text of [
    'await import("../../backend/" + "content/b");',
    "const n = 1;\nawait import(`../../backend/${n}/b.ts`);",
    'const p = "../../backend/content/b";\nawait import(p);',
    'const p = "../../backend/content/b";\nrequire(p);',
    'const p = "../../backend/content/b";\nawait tsx.tsImport(p, import.meta.url);',
    'createRequire(import.meta.url)("../../backend/content/b");',
    'const req = module.createRequire(import.meta.url);\nreq("../../backend/content/b");',
    'export const all = import.meta.glob("../../backend/**");',
  ])
    assertOnlyFailure(check({ ...b, "src/domain/blog/a.ts": text }), "src/domain/blog/a.ts", /cannot read which module/, /literal path/);
  for (const text of [
    'await import("../../backend/content/b");',
    "await import(`../../backend/content/b`);",
    'await tsx.tsImport("../../backend/content/b.ts", import.meta.url);',
    'new Worker(new URL("../../backend/content/b.ts", import.meta.url));',
  ])
    assertOnlyFailure(check({ ...b, "src/domain/blog/a.ts": text }), "src/domain/blog/a.ts", /domain does not import src\/backend\/content\/b\.ts/);
  assertOnlyFailure(check({ "scripts/a.mjs": 'await import(new URL("../src/middleware/http/b.ts", import.meta.url).href);', "src/middleware/http/b.ts": "" }), "scripts/a.mjs", /scripts may use only/);
  const scriptImportingFromFolderUrl = 'const root = new URL("../", import.meta.url);\nawait import(root.href + "b.mjs");';
  assert.deepEqual(check({ "scripts/a.mjs": scriptImportingFromFolderUrl }), []);
  const loadExceptions = [{ file: "domain/blog/a.ts", reason: "fixture" }];
  assert.deepEqual(check({ "src/domain/blog/a.ts": "await import(globalThis.name);" }, { rules: { loadExceptions } }), []);
  assertOnlyFailure(check({ "src/domain/blog/a.ts": "" }, { rules: { loadExceptions } }), "scripts/architecture-rules.mjs", /loads every module by a literal path/, /Delete the exception/);
});

test("a cycle between domain folders fails", () => {
  const files = {
    "src/domain/blog/a.ts": 'import type { B } from "../content/b";\nexport type A = B;',
    "src/domain/content/b.ts": 'import type { C } from "../workflow/c";\nexport type B = C;',
    "src/domain/workflow/c.ts": 'import type { A } from "../blog/a";\nexport type C = A;',
  };
  assertOnlyFailure(check(files), "src/domain", /blog → content → workflow → blog is a cycle/, /src\/domain\/workflow\/c\.ts → src\/domain\/blog\/a\.ts/, /Move the shared part/, guide);
  assert.deepEqual(check({ ...files, "src/domain/workflow/c.ts": "export type C = 1;" }), []);
});

test("a folder with an index is used through it", () => {
  const folder = { "src/backend/content/index.ts": 'export * from "./library";', "src/backend/content/library.ts": "export const a = 1;" };
  assertOnlyFailure(check({ ...folder, "src/backend/publishing/a.ts": 'import "../content/library";' }), "src/backend/publishing/a.ts", /is internal/, /Import src\/backend\/content\/index\.ts/);
  assertOnlyFailure(check({ ...folder, "tests/unit/a.test.ts": 'import "../../src/backend/content/library";' }), "tests/unit/a.test.ts", /or a file below model\//);
  assert.deepEqual(check({
    ...folder,
    "src/backend/publishing/a.ts": 'import "../content";',
    "src/frontend/features/card/index.ts": "",
    "src/frontend/features/card/model/rule.ts": "",
    "src/backend/warehouse/index.ts": "",
    "src/backend/warehouse/readers/lake.ts": "",
    "tests/unit/a.test.ts": 'import "../../src/frontend/features/card/model/rule";\nimport "../../src/backend/warehouse/readers/lake";',
    "src/agent/tools/index.ts": "",
    "src/agent/tools/input.ts": "",
    "src/agent/workflow/mcp.ts": 'import "../tools/input";',
  }), []);
});

test("a relative import must resolve in every folder that TypeScript does not check", () => {
  for (const file of ["src/shared/lib/a.ts", "tests/unit/a.test.ts", "scripts/a.mjs", "tools/a/a.ts", "pipelines/a/a.ts"])
    assertOnlyFailure(check({ [file]: 'import "./missing";' }), file, /"\.\/missing" does not resolve/, /Correct the path/);
  assertOnlyFailure(check({ "scripts/a.mjs": "await tsImport('./missing.ts', import.meta.url);" }), "scripts/a.mjs", /does not resolve/);
  assert.deepEqual(check({ "pipelines/a/a.ts": 'import "./b.js";\nimport "./c.json";\nimport "./d";', "pipelines/a/b.ts": "", "pipelines/a/c.json": "{}", "pipelines/a/d/index.tsx": "" }), []);
});

test("a src path written as text must exist", () => {
  assertOnlyFailure(check({ "tests/unit/a.test.ts": 'const cli = "src/agent/cli/main.ts";' }), "tests/unit/a.test.ts", /names src\/agent\/cli\/main\.ts, which does not exist/, /Write the current path/);
  assertOnlyFailure(check({ "tests/web/a.spec.ts": 'const url = "/src/shared/a.ts";' }), "tests/web/a.spec.ts", /src\/shared\/a\.ts/);
  assertOnlyFailure(check({ "tests/unit/a.test.ts": "const path = /src\\/shared\\/ui\\/A\\.tsx/;" }), "tests/unit/a.test.ts", /src\/shared\/ui\/A\.tsx/);
  assertOnlyFailure(check({ "scripts/a.mjs": "const a = `node src/agent/${name}.ts`;" }), "scripts/a.mjs", /names src\/agent, /);
  const only = { rules: { pathText: { ...rules.pathText, files: ["package.json"] } } };
  assertOnlyFailure(check({ "package.json": '{ "scripts": { "forms": "node src/agent/forms.ts" } }' }, only), "package.json", /src\/agent\/forms\.ts/);
  assertOnlyFailure(check({}, only), "package.json", /missing/);
  assert.deepEqual(check({
    "src/agent/cli/main.ts": "",
    "package.json": '{ "scripts": { "cli": "node src/agent/cli/main.ts", "p": "node pipelines/p/src/cli.ts" } }',
    "scripts/a.mjs": '// was src/app/main.ts\nconst a = "src/agent/cli/main.ts"; const b = "/src/sub"; const c = `src/agent/${name}.ts`;',
  }, only), []);
});

test("a file at an old place fails, and its imports are judged at the new one", () => {
  const moves = { S6: { "src/desktop/blog.ts": "src/backend/blog/blog.ts" }, S7: { "src/app/http.ts": "src/middleware/http/http.ts" } };
  assertOnlyFailure(check({ "src/app/http.ts": "" }, { moves }), "src/app/http.ts", /belongs at src\/middleware\/http\/http\.ts/, /node scripts\/architecture-move\.mjs --step S7/);
  assertOnlyFailure(check({ "src/desktop/blog.ts": "", "src/backend/blog/blog.ts": "" }, { moves }), "src/desktop/blog.ts", /already moved to/, /delete the old one/);
  const failures = check({ "src/desktop/blog.ts": 'import "../app/http";', "src/app/http.ts": "" }, { moves });
  assert.equal(failures.length, 3, failures.join("\n"));
  assertOnlyFailure(failures.filter((failure) => /does not import/.test(failure)), "src/desktop/blog.ts (moves to src/backend/blog/blog.ts)", /backend does not import src\/middleware\/http\/http\.ts/);
});

test("a folder from before the move cannot come back", () => {
  for (const file of ["src/app/content-evals/dataset.ts", "src/renderer/App.tsx", "src/desktop/scheduler.ts"])
    assertOnlyFailure(check({ [file]: "" }, { moves: table.moves }), file, /architecture-move\.mjs --step S\d/);
});

test("exceptions need a reason and disappear with the import, and maxLines only goes down", () => {
  const files = { "src/domain/blog/a.ts": 'import "../../engine/gif/b";', "src/engine/gif/b.ts": "" };
  const entry = { from: "src/domain/blog/a.ts", to: "src/engine/gif/b.ts", rule: "layer", reason: "fixture" };
  assert.deepEqual(check(files, { baseline: { exceptions: [entry] } }), []);
  assertOnlyFailure(check(files, { baseline: { exceptions: [{ ...entry, reason: "" }] } }), "scripts/architecture-baseline.json", /has no reason/);
  assertOnlyFailure(check({ ...files, "src/domain/blog/a.ts": "" }, { baseline: { exceptions: [entry] } }), "scripts/architecture-baseline.json", /no longer happens/, /Delete the exception/);
  const long = { "src/desktop/main.ts": "1;\n2;\n3;\n" };
  const limit = (lines: number) => ({ baseline: { maxLines: { "src/desktop/main.ts": lines } } });
  assert.deepEqual(check(long, limit(3)), []);
  assertOnlyFailure(check(long, limit(2)), "src/desktop/main.ts", /3 lines, over the limit of 2/, /its own module/);
  assertOnlyFailure(check(long, limit(4)), "src/desktop/main.ts", /Lower its maxLines .* from 4 to 3/);
  assertOnlyFailure(check({}, limit(4)), "scripts/architecture-baseline.json", /does not exist/);
  assertOnlyFailure(check({}, { rules: { temporaryPlaces: { "src/shared/contracts.ts": "src/domain/content/a.ts" } } }), "scripts/architecture-rules.mjs", /Delete the line/);
});

test("the briefing package and the mobile site keep their own boundaries", () => {
  assertOnlyFailure(check({ "packages/briefing/ui.ts": 'import "zustand";' }), "packages/briefing/ui.ts", /depends on an app or platform module/);
  assertOnlyFailure(check({ "apps/mobile-briefing/lib/a.ts": 'import "../../../src/shared/lib/b";', "src/shared/lib/b.ts": "" }), "apps/mobile-briefing/lib/a.ts", /imports outside the app/);
  assertOnlyFailure(check({ "apps/mobile-briefing/lib/a.ts": 'import "@/features/sync";' }), "apps/mobile-briefing/lib/a.ts", /imports a feature/);
  assertOnlyFailure(check({ "tests/unit/a.test.ts": 'import "../../packages/briefing/draft";', "packages/briefing/draft.ts": "" }), "tests/unit/a.test.ts", /model or ui public API/);
});

test("every target in the move table has a place, and no two files share one", () => {
  const moves: Record<string, string> = Object.assign({}, ...Object.values(table.moves));
  const targets = Object.values(moves);
  assert.equal(new Set(targets.map((target) => target.toLowerCase())).size, targets.length);
  assert.deepEqual(check(Object.fromEntries(targets.map((target) => [target, target.endsWith(".json") ? "{}" : ""]))), []);
});

function moveIn(root: string, step: string) {
  return spawnSync(process.execPath, [script("architecture-move.mjs").pathname, "--step", step], { cwd: root, encoding: "utf8" });
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });

test("the move tool keeps the spelling of every import and can run again on a later branch", () => {
  const moves = { S3: { "src/shared/lib/hash.ts": "src/shared/node/hash.ts", "src/features/gif/index.ts": "src/engine/gif/index.ts", "src/features/gif/plan.ts": "src/engine/gif/plan.ts" } };
  withFiles({
    "scripts/architecture-moves.json": JSON.stringify({ splits: [], moves }),
    "src/shared/lib/hash.ts": 'import { a } from "./errors";\nexport const hash = a;\n',
    "src/shared/lib/errors.ts": "export const a = 1;\n",
    "src/features/gif/index.ts": "export { plan } from './plan';\n",
    "src/features/gif/plan.ts": 'import { hash } from "../../shared/lib/hash";\nexport const plan = hash;\n',
    "tests/unit/a.test.ts": '// src/shared/lib/hash.ts\nimport { plan } from "../../src/features/gif";\nconst file = "src/shared/lib/hash.ts", pattern = /src\\/shared\\/lib\\/hash.ts/;\ntype H = typeof import("../../src/shared/lib/hash");\n',
    "pipelines/p/a.ts": 'import { hash } from "../../src/shared/lib/hash.js";\n',
    "scripts/a.mjs": "const { hash } = await tsImport('../src/shared/lib/hash.ts', import.meta.url);\n",
  }, (root) => {
    git(root, "init", "-q");
    git(root, "add", "-A");
    const moved = moveIn(root, "S3");
    assert.equal(moved.status, 0, moved.stderr);
    assert.match(moved.stdout, /3 files moved, 3 others rewritten/);
    assert.match(moved.stdout, /6 of 6 touched files are unchanged apart from paths/);
    const read = (file: string) => readFileSync(path.join(root, file), "utf8");
    assert.equal(read("src/shared/node/hash.ts"), 'import { a } from "../lib/errors";\nexport const hash = a;\n');
    assert.equal(read("src/engine/gif/index.ts"), "export { plan } from './plan';\n");
    assert.equal(read("src/engine/gif/plan.ts"), 'import { hash } from "../../shared/node/hash";\nexport const plan = hash;\n');
    assert.equal(read("tests/unit/a.test.ts"), '// src/shared/node/hash.ts\nimport { plan } from "../../src/engine/gif";\nconst file = "src/shared/node/hash.ts", pattern = /src\\/shared\\/node\\/hash.ts/;\ntype H = typeof import("../../src/shared/node/hash");\n');
    assert.equal(read("pipelines/p/a.ts"), 'import { hash } from "../../src/shared/node/hash.js";\n');
    assert.equal(read("scripts/a.mjs"), "const { hash } = await tsImport('../src/shared/node/hash.ts', import.meta.url);\n");
    assert.ok(!existsSync(path.join(root, "src/features")));
    assert.match(git(root, "status", "--short"), /^AM src\/shared\/node\/hash\.ts$/m);
    const fileFromBranchBeforeMove = "tests/unit/b.test.ts";
    writeFileSync(path.join(root, fileFromBranchBeforeMove), 'import { hash } from "../../src/shared/lib/hash";\n');
    const again = moveIn(root, "S3");
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout, /0 files moved, 3 had already moved, 1 others rewritten/);
    assert.equal(read(fileFromBranchBeforeMove), 'import { hash } from "../../src/shared/node/hash";\n');
  });
});

test("the split follows each name and leaves no unused import or old file", () => {
  const splits = [
    { from: "src/shared/contracts.ts", names: ["Project", "empty"], to: "src/domain/content/project.ts" },
    { from: "src/shared/contracts.ts", names: ["Bridge"], to: "src/middleware/ipc/contract.ts" },
    { from: "src/shared/outbound.ts", names: ["name"], to: "src/domain/content/outbound.ts" },
  ];
  withFiles({
    "scripts/architecture-moves.json": JSON.stringify({ splits, moves: {} }),
    "src/shared/editor.ts": "export type Editor = 1;\n",
    "src/shared/contracts.ts": 'import type { Editor } from "./editor";\n/** One card. */\nexport interface Project {\n  id: string;\n}\nexport const empty: Project = { id: "" };\nexport interface Bridge {\n  editor: Editor;\n  load(): Project;\n}\n',
    "src/shared/outbound.ts": 'import { z } from "zod";\n\nconst name = z.string();\nexport const file = { name };\n',
    "src/app/a.ts": 'import { empty, type Bridge, type Project } from "../shared/contracts";\nexport type A = import("../shared/contracts").Bridge;\n',
  }, (root) => {
    git(root, "init", "-q");
    git(root, "add", "-A");
    const result = moveIn(root, "S2");
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Every statement is unchanged/);
    const read = (file: string) => readFileSync(path.join(root, file), "utf8");
    assert.ok(!existsSync(path.join(root, "src/shared/contracts.ts")));
    assert.equal(read("src/domain/content/project.ts"), '/** One card. */\nexport interface Project {\n  id: string;\n}\nexport const empty: Project = { id: "" };\n');
    assert.equal(read("src/middleware/ipc/contract.ts"), 'import type { Editor } from "../../shared/editor";\nimport type { Project } from "../../domain/content/project";\n\nexport interface Bridge {\n  editor: Editor;\n  load(): Project;\n}\n');
    assert.equal(read("src/domain/content/outbound.ts"), 'import { z } from "zod";\n\nexport const name = z.string();\n');
    assert.equal(read("src/shared/outbound.ts"), 'import { name } from "../domain/content/outbound";\n\nexport const file = { name };\n');
    assert.equal(read("src/app/a.ts"), 'import { type Bridge } from "../middleware/ipc/contract";\nimport { empty, type Project } from "../domain/content/project";\nexport type A = import("../middleware/ipc/contract").Bridge;\n');
  });
});
