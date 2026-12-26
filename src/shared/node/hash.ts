import { createHash, type BinaryLike } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";

/** Hex SHA-256 digest used for content fingerprints, cache keys and integrity checks. */
export const sha256Hex = (data: BinaryLike) =>
  createHash("sha256").update(data).digest("hex");
/** Persisted media source version; analysis results and mosaic plans compare against it. */
export const sourceVersion = (info: { size: number; mtimeMs: number }) =>
  sha256Hex(`${info.size}:${info.mtimeMs}`);
/** SHA-256 of a file's bytes, read in chunks so a large media file is never held in memory. */
export async function sha256File(file: string, options?: { signal?: AbortSignal }) {
  const hash = createHash("sha256");
  if (options?.signal) {
    await pipeline(createReadStream(file), hash, { signal: options.signal });
  } else {
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  }
  return hash.digest("hex");
}
