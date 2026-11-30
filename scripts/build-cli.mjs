import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { chmod, readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

// Single self-contained file: zod is bundled so the CLI runs from any directory.
// The agent guide is embedded too, so `reels help agent` matches this build without the repository.
export async function buildCli(outfile) {
  const agentGuide = await readFile("skills/reels-cli/SKILL.md", "utf8");
  // One guide per job (`reels help agent <topic>`), embedded the same way.
  const topicsDir = "skills/reels-cli/topics";
  const agentTopics = {};
  for (const file of (await readdir(topicsDir)).filter((name) => name.endsWith(".md")).sort())
    agentTopics[file.slice(0, -3)] = await readFile(path.join(topicsDir, file), "utf8");
  await build({
    entryPoints: ["src/app/cli/main.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    sourcemap: true,
    // Bundled CommonJS dependencies call require() (better-sqlite3, pulled in by LangGraph's
    // SqliteSaver when `store migrate` reads workflow checkpoints); an ESM bundle has none.
    banner: {
      js: '#!/usr/bin/env node\nimport { createRequire as __reelsCreateRequire } from "node:module";\nconst require = __reelsCreateRequire(import.meta.url);',
    },
    define: {
      __REELS_AGENT_GUIDE__: JSON.stringify(agentGuide),
      __REELS_AGENT_TOPICS__: JSON.stringify(agentTopics),
    },
  });
  await chmod(outfile, 0o755);
}

/** bun REELS_BUN, then PATH, then ~/.bun/bin/bun (the same order as `reels blog-outreach`). */
function findBun() {
  const executable = (file) => {
    try {
      accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (process.env.REELS_BUN) return executable(process.env.REELS_BUN) ? process.env.REELS_BUN : undefined;
  const onPath = (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter(Boolean)
    .map((folder) => path.join(folder, "bun"))
    .find(executable);
  const home = path.join(homedir(), ".bun/bin/bun");
  return onPath ?? (executable(home) ? home : undefined);
}

// The blog outreach records (pipelines/blog-outreach-bun) as one file that `reels blog-outreach` runs
// with bun from beside reels.mjs. bun build --target bun when bun is installed; otherwise esbuild
// writes the same single ESM file with bun:sqlite left as an import, so a machine without bun
// (CI) still builds and packages.
export async function buildBlogOutreach(outfile) {
  const entry = "pipelines/blog-outreach-bun/cli.ts";
  const bun = findBun();
  if (bun) {
    execFileSync(bun, ["build", entry, "--target", "bun", "--outfile", outfile], { stdio: ["ignore", "ignore", "inherit"] });
  } else {
    console.warn("build-cli: bun not found; bundling blog-outreach.js with esbuild instead of bun build");
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
      target: "esnext",
      external: ["bun:sqlite"],
    });
  }
  await chmod(outfile, 0o644);
}
