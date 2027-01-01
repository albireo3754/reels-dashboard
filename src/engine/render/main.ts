/** Entry of the bundled reels-editor runtime. It owns its media tools: host PATH is never consulted. */
import { errorMessage } from "../../shared/lib/errors";
import path from "node:path";
import { main } from "./cli";

const runtime = process.env.REELS_EDITOR_RUNTIME || __dirname;
process.env.PATH = path.join(runtime, "bin") + ":/usr/bin:/bin";
main(process.argv.slice(2), runtime).catch((error: unknown) => {
  const message = errorMessage(error);
  process.stderr.write("Editor error: " + message + "\n");
  process.exitCode = 1;
});
