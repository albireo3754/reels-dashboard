// `npm run cli:surface`: records the current CLI surface for tests/unit/cli-surface.test.ts to compare. The script in
// package.json names the file, because src does not know the tests.
import { writeFile } from "node:fs/promises";
import { surfaceText } from "./surface";

const [target] = process.argv.slice(2);
if (!target) throw new Error("Name the file to write: npm run cli:surface");
await writeFile(target, await surfaceText());
