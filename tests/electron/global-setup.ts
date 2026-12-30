import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/** Runs `npm run <script>` when any of its outputs is missing, then insists they exist. */
function ensureBuilt(script: string, outputs: string[], label: string) {
  if (outputs.every((file) => existsSync(file))) return;
  execFileSync("npm", ["run", script], { stdio: "inherit" });
  for (const file of outputs) {
    if (!existsSync(file)) throw new Error(`Missing ${label}: ${file}`);
  }
}

export default function ensureDevelopmentBuild() {
  if (process.env.REELS_ELECTRON_EXECUTABLE) return;

  ensureBuilt(
    "build",
    ["dist-electron/main.cjs", "dist-electron/preload.cjs", "dist/index.html"],
    "Electron test build output",
  );
  // A fresh worktree has no Swift helpers; the Edits and iCloud delivery specs start the real ones.
  if (process.platform === "darwin")
    ensureBuilt(
      "build:native",
      ["native/photosindex/.build/photosindex", "native/editsax/.build/editsax"],
      "native helper",
    );
}
