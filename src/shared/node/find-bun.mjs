import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

function executableFile(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Locate the bun executable in the shared order: REELS_BUN, PATH, then ~/.bun/bin/bun.
 * Returns `{ bun }` when found, `{ invalidConfigured }` when REELS_BUN is set but not an
 * executable file, or `{}` when missing everywhere.
 */
export function resolveBun(env = process.env) {
  const configured = env.REELS_BUN;
  if (configured) {
    return executableFile(configured)
      ? { bun: configured }
      : { invalidConfigured: configured };
  }
  for (const folder of (env.PATH ?? "").split(path.delimiter)) {
    if (!folder) continue;
    const candidate = path.join(folder, "bun");
    if (executableFile(candidate)) return { bun: candidate };
  }
  const fallback = path.join(env.HOME || homedir(), ".bun/bin/bun");
  return executableFile(fallback) ? { bun: fallback } : {};
}
