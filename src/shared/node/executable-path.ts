import { accessSync, constants, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Where the user's own tools live, and how to find one.
 *
 * An app opened from Finder/Dock gets launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
 * so Homebrew, volta, bun or npm installs are not found. Every child that runs a user
 * tool (codex, ffmpeg, aside) therefore builds its PATH the same way: the caller's PATH
 * first, then the user install folders that exist.
 */

/** Where the user's CLIs live when they were installed without root. */
export function userBinDirs(home = os.homedir()): string[] {
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local/bin"),
    path.join(home, ".npm-global/bin"),
    path.join(home, ".volta/bin"),
    path.join(home, ".bun/bin"),
  ];
}

/**
 * Prepends the user install dirs that exist and are not already in PATH.
 *
 * Entries already in PATH keep their order, so an explicit PATH from the caller wins.
 * An empty entry is dropped: it would put the working folder on PATH.
 */
export function withUserBinDirs(
  env: NodeJS.ProcessEnv,
  exists: (dir: string) => boolean = existsSync,
  home = os.homedir(),
): NodeJS.ProcessEnv {
  const current = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const extra = userBinDirs(home).filter(
    (dir) => !current.includes(dir) && exists(dir),
  );
  if (!extra.length) return env;
  return { ...env, PATH: [...extra, ...current].join(path.delimiter) };
}

/** True when `file` exists and this user may execute it. */
export function isExecutableFile(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The folders to look in for a user tool: the caller's PATH, then the user install dirs
 * that exist, without duplicates or empty entries.
 */
export function searchDirs(
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir(),
  exists: (dir: string) => boolean = existsSync,
): string[] {
  const dirs = [
    ...(env.PATH ?? "").split(path.delimiter),
    ...userBinDirs(home).filter(exists),
  ].filter(Boolean);
  return [...new Set(dirs)];
}

/**
 * The absolute path of `name` in `dirs`, or undefined. A `name` that already carries a
 * folder is returned as given: the caller names a file, not a command to look up.
 */
export function resolveExecutable(
  name: string,
  dirs: readonly string[],
  exists: (file: string) => boolean = isExecutableFile,
): string | undefined {
  if (name.includes(path.sep)) return name;
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    if (exists(candidate)) return candidate;
  }
  return undefined;
}
