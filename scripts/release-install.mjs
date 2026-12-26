// Downloads a release built by the Release workflow and stages it; --swap also replaces the running build.
// Usage: npm run release:install -- [tag] [--swap]   (run in the main folder, on main)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { resignNativeHelpers } from "./release-resign.mjs";
import { signApp } from "./sign-app.mjs";

const args = process.argv.slice(2), swap = args.includes("--swap");
const run = (file, argv, options = {}) => execFileSync(file, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }).trim();
const tag = args.find((value) => !value.startsWith("--")) ?? JSON.parse(run("gh", ["release", "list", "--limit", "100", "--json", "tagName"]))
  .find((release) => release.tagName.startsWith("build-"))?.tagName; // local-* releases are archived old builds
if (!tag || !/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error("No release tag. List them with: gh release list");
const staging = path.resolve("release/pending", tag);
rmSync(staging, { recursive: true, force: true });
mkdirSync(staging, { recursive: true });
run("gh", ["release", "download", tag, "--dir", staging, "--pattern", "*.zip", "--pattern", "*.sha256"]);
const zip = readdirSync(staging).find((name) => name.endsWith(".zip"));
if (!zip) throw new Error("Release " + tag + " has no zip asset");
const expected = readFileSync(path.join(staging, zip + ".sha256"), "utf8").split(/\s+/)[0];
const actual = createHash("sha256").update(readFileSync(path.join(staging, zip))).digest("hex");
if (expected !== actual) throw new Error("Checksum mismatch for " + zip + "; nothing was installed");
run("/usr/bin/ditto", ["-x", "-k", path.join(staging, zip), staging]);
const app = path.join(staging, "Reels Dashboard.app");
if (!existsSync(path.join(app, "Contents/MacOS/Reels Dashboard"))) throw new Error("The archive does not contain Reels Dashboard.app");
// Cloud builds carry ad-hoc helpers; the grants on this Mac belong to the Developer ID identity.
const signed = resignNativeHelpers(app);
// Then the app itself, as a local package:mac does, so its grants also survive the swap.
signApp(app, { ...process.env, PHOTOSINDEX_SIGNING_MODE: "developer-id" });
run(path.join(app, "Contents/Resources/editor-runtime/reels-editor"), ["--help"], { env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME } });
if (!swap) {
  console.log(JSON.stringify({ tag, staged: app, signed, next: "npm run release:install -- " + tag + " --swap" }));
  process.exit(0);
}
// The app is single-instance with a fixed profile: quit it, keep the previous build, then start the new one.
const live = path.resolve("release/mac-arm64"), liveApp = path.join(live, "Reels Dashboard.app");
try { run("/usr/bin/osascript", ["-e", 'tell application id "io.github.reelsdashboard.desktop" to quit']); } catch { /* not running */ }
for (let attempt = 0; attempt < 30; attempt++) {
  try { run("/usr/bin/pgrep", ["-f", "Reels Dashboard.app/Contents/MacOS/Reels Dashboard"]); } catch { break; }
  if (attempt === 29) throw new Error("Reels Dashboard is still running; nothing was replaced");
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
if (existsSync(live)) {
  const backups = path.resolve("release/backups");
  mkdirSync(backups, { recursive: true });
  renameSync(live, path.join(backups, "mac-arm64-before-" + tag));
}
mkdirSync(live, { recursive: true });
renameSync(app, liveApp);
run("/usr/bin/open", ["-n", "--env", "REELS_DEV_MODE=1", liveApp]);
console.log(JSON.stringify({ tag, installed: liveApp, signed, backup: "release/backups/mac-arm64-before-" + tag }));
