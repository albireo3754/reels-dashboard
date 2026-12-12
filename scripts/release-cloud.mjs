// Starts the Release workflow on main and waits for it. Usage: npm run release:cloud [-- --publish]
import { execFileSync } from "node:child_process";

const gh = (args, options = {}) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }).trim();
const publish = process.argv.includes("--publish");
const latest = () => JSON.parse(gh(["run", "list", "--workflow", "release.yml", "--limit", "1", "--json", "databaseId,status,conclusion,url,createdAt"]))[0];
const before = latest()?.databaseId;
gh(["workflow", "run", "release.yml", "--ref", "main", "-f", "publish=" + publish]);
let run;
for (let attempt = 0; attempt < 30; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  run = latest();
  if (run && run.databaseId !== before) break;
}
if (!run || run.databaseId === before) throw new Error("The Release run did not appear. Check: gh run list --workflow release.yml");
console.log("Release run: " + run.url);
try {
  execFileSync("gh", ["run", "watch", String(run.databaseId), "--exit-status", "--interval", "20"], { stdio: "inherit" });
} catch {
  console.error("Release failed. Log: gh run view " + run.databaseId + " --log-failed");
  process.exit(1);
}
const release = JSON.parse(gh(["release", "list", "--limit", "1", "--json", "tagName,isDraft"]))[0];
console.log(JSON.stringify({ tag: release.tagName, draft: release.isDraft, install: "npm run release:install -- " + release.tagName }));
