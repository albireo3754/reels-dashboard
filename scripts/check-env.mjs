// Freezes the set of environment variables the code reads. A new behaviour switch must be an argument,
// a stored setting or plain code, never a new environment variable (2026-12-22 owner decision).
// Existing names stay in scripts/env-baseline.json; remove a name there when its last read is deleted.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const roots = ["src", "scripts", "pipelines", "packages", "apps", "automation"];
const skip = new Set(["node_modules", "dist", ".next", ".open-next", ".wrangler", ".build", "tests", "test"]);
const files = (dir) => {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => e.isDirectory()
    ? skip.has(e.name) ? [] : files(path.join(dir, e.name))
    : /\.(?:[mc]?ts|tsx|[mc]?js|jsx)$/.test(e.name) && !/\.(?:test|spec)\./.test(e.name) ? [path.join(dir, e.name)] : []);
};

/** Names read as process.env.NAME, process.env["NAME"] or import.meta.env.NAME. */
export function envNames(source) {
  const names = new Set();
  for (const m of source.matchAll(/\b(?:process|import\.meta)\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["'`]([^"'`]+)["'`]\s*\])/g))
    names.add(m[1] ?? m[2]);
  return names;
}

export function newEnvNames(sources, baseline) {
  const allowed = new Set(baseline), found = new Map();
  for (const [file, source] of sources)
    for (const name of envNames(source)) if (!allowed.has(name) && !found.has(name)) found.set(name, file);
  return found;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const baselineFile = path.resolve("scripts/env-baseline.json");
  const sources = roots.flatMap((root) => files(path.resolve(root))).map((file) => [path.relative(process.cwd(), file), readFileSync(file, "utf8")]);
  if (process.argv[2] === "--write") {
    const all = new Set(sources.flatMap(([, source]) => [...envNames(source)]));
    writeFileSync(baselineFile, JSON.stringify([...all].sort(), null, 2) + "\n");
  } else {
    const added = newEnvNames(sources, JSON.parse(readFileSync(baselineFile, "utf8")));
    if (added.size) {
      for (const [name, file] of added) console.error(file + ": new environment variable " + name);
      console.error("Do not add environment variables. Pass an argument, store a setting, or decide in code.");
      process.exit(1);
    }
    console.info("No new environment variables.");
  }
}
