import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

export default function ensureDevelopmentBuild() {
  if (process.env.REELS_ELECTRON_EXECUTABLE) return;

  const filesEveryLaunchLoads = [
    "dist-electron/main.cjs",
    "dist-electron/preload.cjs",
    "dist/index.html",
  ];
  if (filesEveryLaunchLoads.every((file) => existsSync(file))) return;

  execFileSync("npm", ["run", "build"], { stdio: "inherit" });
  for (const file of filesEveryLaunchLoads) {
    if (!existsSync(file))
      throw new Error(`Missing Electron test build output: ${file}`);
  }
}
