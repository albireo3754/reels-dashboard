// electron-builder afterPack hook: signs the packaged app itself with the local Developer ID.
// "identity": null leaves the app ad-hoc signed, so its designated requirement is the cdhash of that one
// build. macOS ties the Accessibility and Screen Recording grants to that requirement, and every local
// build silently lost them. A Developer ID requirement (bundle identifier + team) stays the same across builds.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { signingIdentity } from "./build-edits-native.mjs";

const run = (file, args) => execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Returns the codesign argument lists for one app, or [] when the disposable CI mode keeps it ad-hoc. */
export function appSigningPlan(app, identity) {
  if (identity === "-") return [];
  // No --deep: the bundled PhotosIndex.app and editsax keep their own identifiers and entitlements.
  return [["--force", "--sign", identity, app], ["--verify", "--strict", app]];
}

export function signApp(app, env = process.env) {
  const identity = signingIdentity(env, () => run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]));
  const plan = appSigningPlan(app, identity);
  for (const args of plan) run("/usr/bin/codesign", args);
  return plan.length > 0;
}

export default async function afterPack(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = path.join(context.appOutDir, context.packager.appInfo.productFilename + ".app");
  console.info(signApp(app) ? "Signed the app with the local Developer ID." : "CI ad-hoc mode: the app stays ad-hoc signed.");
}
