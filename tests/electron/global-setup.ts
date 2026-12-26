import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

export default function ensureDevelopmentBuild() {
  if (process.env.REELS_ELECTRON_EXECUTABLE) return;

  // Build once before workers start. A missing entry opens a native dialog per launch.
  const required = [
    "dist-electron/main.cjs",
    "dist-electron/preload.cjs",
    "dist/index.html",
  ];
  if (required.every((file) => existsSync(file))) return;

  execFileSync("npm", ["run", "build"], { stdio: "inherit" });
  for (const file of required) {
    if (!existsSync(file))
      throw new Error(`Missing Electron test build output: ${file}`);
  }
}
