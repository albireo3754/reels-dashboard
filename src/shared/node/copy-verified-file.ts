import { constants, type Stats } from "node:fs";
import { copyFile, stat } from "node:fs/promises";
import path from "node:path";
import { sha256File } from "../lib/hash";

export async function copyVerifiedFile(source: string, output: string, before?: Stats) {
  const info = before ?? await stat(source);
  const sourceHash = await sha256File(source);
  await copyFile(source, output, constants.COPYFILE_EXCL);
  const after = await stat(source);
  const outputHash = await sha256File(output);
  if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || outputHash !== sourceHash)
    throw new Error(`Media changed or copy verification failed: ${path.basename(source)}. Inspect the incomplete destination before retrying.`);
  return {bytes:after.size,sha256:outputHash};
}
