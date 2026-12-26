// Uploads a replaced local build to a draft GitHub release, checks the uploaded copy, then deletes the local one.
// Usage: npm run release:archive -- <build folder under release/backups> <commit on GitHub>
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const run = (file, argv) => execFileSync(file, argv, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const [folder, commit] = process.argv.slice(2);
if (!folder || !commit) throw new Error("Usage: npm run release:archive -- <release/backups/folder> <commit>");
const build = path.resolve(folder), app = path.join(build, "Reels Dashboard.app");
// Only a replaced build may be deleted, never the running one or a staged one.
if (path.dirname(build) !== path.resolve("release/backups")) throw new Error("Not a folder in release/backups: " + folder);
if (!existsSync(app)) throw new Error("No Reels Dashboard.app in " + folder);
const sha = run("git", ["rev-parse", "--verify", commit + "^{commit}"]), short = sha.slice(0, 7);
const tag = "local-" + new Date().toISOString().slice(0, 10).replaceAll("-", "") + "-" + short;
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const temp = mkdtempSync(path.join(tmpdir(), "reels-release-"));
try {
  const name = "Reels-Dashboard-" + short + "-mac-arm64.zip", zip = path.join(temp, name), copy = path.join(temp, "copy");
  run("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, zip]);
  const expected = digest(zip);
  writeFileSync(zip + ".sha256", expected + "  " + name + "\n");
  // Always a draft: the repository is public and the bundle carries a GPL FFmpeg (docs/release.md).
  run("gh", ["release", "create", tag, zip, zip + ".sha256", "--draft", "--target", sha,
    "--title", "Reels Dashboard " + short + " (local)", "--notes", "Previous local macOS arm64 build of " + sha + "."]);
  run("gh", ["release", "download", tag, "--dir", copy, "--pattern", "*.zip"]);
  if (digest(path.join(copy, name)) !== expected) throw new Error("Uploaded copy differs; the local build was kept");
  rmSync(build, { recursive: true });
  console.log(JSON.stringify({ tag, deleted: folder }));
} finally {
  rmSync(temp, { recursive: true, force: true });
}
