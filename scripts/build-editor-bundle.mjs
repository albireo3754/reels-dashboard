import { build } from "esbuild";
import path from "node:path";

/**
 * Bundles the TypeScript editor engine. The native canvas module stays outside the bundle and is
 * loaded from ./vendor/canvas beside it: electron-builder drops any node_modules folder from extraResources.
 */
export async function buildEditorBundle(outfile) {
  await build({
    entryPoints: ["src/app/editor-engine/main.ts"],
    outfile,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    alias: { "@napi-rs/canvas": "./vendor/canvas/index.js" },
    external: ["./vendor/canvas/index.js"],
    sourcemap: false,
    logLevel: "warning",
  });
  return path.resolve(outfile);
}
