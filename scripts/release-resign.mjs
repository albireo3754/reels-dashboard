// Re-signs the native helpers of a cloud-built app with the local Developer ID, as a local package:mac would.
// The Release workflow has no Developer ID key, so its helpers are ad-hoc signed; macOS ties the Photos and
// Accessibility grants to the signing identity. Usage: node scripts/release-resign.mjs <Reels Dashboard.app>
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { signingIdentity } from "./build-edits-native.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (file, args, options = {}) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options });
// codesign prints its description on stderr.
const describe = (target) => execFileSync("/bin/sh", ["-c", 'codesign -dvv "$1" 2>&1', "sh", target], { encoding: "utf8" });

export function resignNativeHelpers(app) {
  const native = path.join(app, "Contents/Resources/native");
  const photosApp = path.join(native, "PhotosIndex.app"), editsax = path.join(native, "editsax");
  for (const target of [photosApp, editsax]) if (!existsSync(target)) throw new Error("Missing native helper: " + target);
  // Same script, identifier and entitlements as build-app.sh; developer-id mode refuses any other identity.
  run("/bin/zsh", [path.join(repo, "native/photosindex/scripts/sign-app.sh"), photosApp,
    path.join(repo, "native/photosindex/AppBundle/PhotosIndex.entitlements")],
    { env: { ...process.env, PHOTOSINDEX_SIGNING_MODE: "developer-id", CI: "" } });
  const identity = signingIdentity({ ...process.env, PHOTOSINDEX_SIGNING_MODE: "developer-id" }, () =>
    run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]));
  run("/usr/bin/codesign", ["--force", "--options", "runtime", "--identifier", "io.github.reelsdashboard.editsax", "--sign", identity, editsax]);
  const report = {};
  for (const [name, target, deep] of [["PhotosIndex.app", photosApp, true], ["editsax", editsax, false]]) {
    run("/usr/bin/codesign", ["--verify", "--strict", ...(deep ? ["--deep"] : []), target]);
    const authority = /^Authority=(Developer ID Application: .+)$/m.exec(describe(target))?.[1];
    if (!authority) throw new Error(name + " is not signed with a Developer ID Application identity");
    report[name] = authority;
  }
  return report;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Usage: node scripts/release-resign.mjs <Reels Dashboard.app>");
  console.log(JSON.stringify(resignNativeHelpers(path.resolve(process.argv[2]))));
}
