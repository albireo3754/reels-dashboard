import os from "node:os";
import path from "node:path";

/** The app's user-data folder, which holds the private connection file. */
export function agentRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.REELS_USER_DATA
    ? path.resolve(env.REELS_USER_DATA)
    : path.join(
        os.homedir(),
        "Library",
        "Application Support",
        "Reels Dashboard",
      );
}
