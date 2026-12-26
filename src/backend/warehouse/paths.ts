import fs from "node:fs";
import path from "node:path";
import { fail } from "./types";
export const resolveDbPath = (
  profileRoot: string,
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
) =>
  path.resolve(
    cwd,
    explicit ||
      env.REELS_WAREHOUSE_PATH ||
      path.join(profileRoot, "warehouse.sqlite"),
  );
export const sourcesPath = (db: string) => `${db}.sources`;
export const journalPath = (db: string) =>
  path.join(sourcesPath(db), "references.jsonl");
export const agentEventsJournalPath = (db: string) =>
  path.join(sourcesPath(db), "agent-events.jsonl");
export function noLinks(file: string) {
  for (let p = path.resolve(file); ; p = path.dirname(p)) {
    try {
      const s = fs.lstatSync(p);
      if (s.isSymbolicLink() || (s.isFile() && s.nlink > 1))
        fail(
          "UNSAFE_PATH",
          "Output paths must not contain symbolic or hard links.",
        );
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    if (path.dirname(p) === p) break;
  }
}
export function canonical(file: string): string {
  if (fs.existsSync(file)) return fs.realpathSync(file);
  return path.join(
    canonical(path.dirname(path.resolve(file))),
    path.basename(file),
  );
}
export function validatePaths(db: string, sources: string[] = []) {
  for (const p of [
    db,
    `${db}.lock`,
    sourcesPath(db),
    journalPath(db),
    agentEventsJournalPath(db),
    path.join(sourcesPath(db), "config.json"),
  ])
    noLinks(p);
  for (let p = path.dirname(path.resolve(db)); ; p = path.dirname(p)) {
    if (fs.existsSync(path.join(p, ".git")))
      fail("UNSAFE_PATH", "Warehouse output must be outside a Git worktree.");
    if (path.dirname(p) === p) break;
  }
  const dest = canonical(db);
  for (const source of sources) {
    const src = canonical(source);
    if (
      dest === src ||
      (fs.existsSync(src) &&
        fs.statSync(src).isDirectory() &&
        (dest.startsWith(src + path.sep) ||
          canonical(sourcesPath(db)).startsWith(src + path.sep)))
    )
      fail("SOURCE_OUTPUT_COLLISION", "Warehouse overlaps a source.");
    if (fs.existsSync(db) && fs.existsSync(source)) {
      const a = fs.statSync(db),
        b = fs.statSync(source);
      if (a.dev === b.dev && a.ino === b.ino)
        fail("SOURCE_OUTPUT_COLLISION", "Warehouse aliases a source.");
    }
  }
}
