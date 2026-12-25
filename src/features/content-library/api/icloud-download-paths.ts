import { lstat, opendir, realpath, statfs } from "node:fs/promises";
import path from "node:path";
import type {
  DownloadStart,
  DriveProvider,
  DriveStatus,
} from "../../../domain/publishing/icloud-download";
import { isMissing } from "../../../shared/node/fs";

export function fail(code: string, detail: string): never {
  throw Object.assign(new Error(code + ": " + detail), { code });
}
export const normalized = (p: string) => p.normalize("NFC");
export function within(base: string, candidate: string) {
  const rel = path.relative(normalized(base), normalized(candidate));
  return (
    !!rel && !rel.startsWith("../") && rel !== ".." && !path.isAbsolute(rel)
  );
}
export async function signature(file: string) {
  const info = await lstat(file, { bigint: true });
  if (info.isSymbolicLink() || !(info.isDirectory() || info.isFile()))
    fail("UNSAFE_PATH", file);
  return {
    dev: String(info.dev),
    ino: String(info.ino),
    size: Number(info.size),
    mtime: String(info.mtimeNs),
    directory: info.isDirectory(),
  };
}
export type Signature = Awaited<ReturnType<typeof signature>>;
export function sameId(
  a: Pick<Signature, "dev" | "ino">,
  b: Pick<Signature, "dev" | "ino">,
) {
  return a.dev === b.dev && a.ino === b.ino;
}
export function sameFile(a: Signature, b: Signature) {
  return (
    sameId(a, b) &&
    a.size === b.size &&
    a.mtime === b.mtime &&
    !a.directory &&
    !b.directory
  );
}
export async function checked(file: string) {
  if (normalized(await realpath(file)) !== normalized(file))
    fail("UNSAFE_PATH", file);
  return signature(file);
}
export async function existingAncestor(file: string): Promise<string> {
  try {
    await checked(file);
    return file;
  } catch (e) {
    if (!isMissing(e) || file === path.dirname(file)) throw e;
    // A dangling symlink is not a missing directory that can be created.
    const info = await lstat(file).catch((error) => {
      if (!isMissing(error)) throw error;
    });
    if (info) fail("UNSAFE_PATH", file);
    return existingAncestor(path.dirname(file));
  }
}
export interface SelectedFile {
  source: string;
  relative: string;
  original: Signature;
  parent: Signature;
  status: DriveStatus;
}
export async function selectFiles(
  rootPath: string,
  input: DownloadStart,
  provider: DriveProvider,
  signal: AbortSignal,
) {
  const roots = input.paths.map((p) => normalized(path.resolve(p))).sort();
  for (const [i, p] of roots.entries()) {
    if (!within(rootPath, p)) fail("OUTSIDE_ICLOUD", p);
    if (roots.slice(0, i).some((other) => other === p || within(other, p)))
      fail("OVERLAPPING_PATHS", p);
  }
  if (!(await lstat(rootPath)).isDirectory()) fail("UNSAFE_PATH", rootPath);
  const root = await realpath(rootPath);
  const targets = roots.map((p) =>
    path.join(root, path.relative(normalized(rootPath), p)),
  );
  let base = path.dirname(targets[0]);
  while (targets.some((p) => !within(base, p))) base = path.dirname(base);
  const files: SelectedFile[] = [];
  const seen = new Set<string>();
  let visits = 0;
  async function visit(file: string, depth: number) {
    signal.throwIfAborted();
    if (++visits > 10_000 || depth > 32)
      fail("SELECTION_LIMIT", "directory traversal limit");
    const info = await checked(file);
    if (info.directory && depth > 0 && !input.recursive) return;
    const status = await provider.inspect(file);
    if (status.directory !== info.directory) fail("SOURCE_CHANGED", file);
    if (info.directory) {
      if (depth === 0 && targets.length === 1) base = file;
      if (status.package) {
        if (depth === 0) fail("UNSUPPORTED_ITEM", "package directory");
        return;
      }
      // Verify identity immediately before listing. Never enumerate the Drive root.
      if (!within(root, file) || !sameId(info, await checked(file)))
        fail("UNSAFE_PATH", file);
      const dir = await opendir(file);
      for await (const child of dir) {
        if (child.name.startsWith(".")) {
          if (++visits > 10_000)
            fail("SELECTION_LIMIT", "directory traversal limit");
          continue;
        }
        await visit(path.join(file, child.name), depth + 1);
      }
      if (!sameId(info, await checked(file))) fail("SOURCE_CHANGED", file);
      return;
    }
    if (!status.ubiquitous) fail("NOT_UBIQUITOUS", file);
    // inspect can overlap the provider replacing a placeholder with its local file.
    // Pin the preflight identity after observing its status.
    const original = await checked(file);
    if (original.directory || original.size !== info.size)
      fail("SOURCE_CHANGED", file);
    if (!Number.isSafeInteger(original.size) || original.size < 0)
      fail("SIZE_UNKNOWN", file);
    if (files.length >= 1000) fail("SELECTION_LIMIT", "1000 files");
    const relative = normalized(path.relative(base, file));
    const key = normalized(relative).toLowerCase();
    if (seen.has(key)) fail("OVERLAPPING_PATHS", file);
    seen.add(key);
    files.push({
      source: file,
      relative,
      original,
      parent: await checked(path.dirname(file)),
      status,
    });
  }
  for (const file of targets) {
    // Walk only the named descendants of the trusted, canonical anchor.
    let current = root;
    for (const part of path.relative(root, file).split(path.sep)) {
      current = path.join(current, part);
      await checked(current);
    }
    await visit(file, 0);
  }
  return {
    root,
    files: files.sort((a, b) => a.source.localeCompare(b.source)),
  };
}
export async function diskBudget(
  provider: DriveProvider,
  sourceVolumePath: string,
  destinationParent: string | null,
  downloadBytes: number,
  copyBytes: number,
) {
  const source = await readVolume(sourceVolumePath);
  const destination = destinationParent
    ? await readVolume(destinationParent)
    : null;
  if (destination && (!destination.local || destination.ubiquitous))
    fail("COPY_LOCATION", destinationParent!);
  const required = downloadBytes + copyBytes;
  if (!Number.isSafeInteger(required))
    fail("SIZE_UNKNOWN", "sum exceeds safe integer range");
  const marginBytes = required > 0 ? 5 * 1024 ** 3 : 0;
  // Distinct APFS volumes can draw from a single pool. Use both limits for a mixed write.
  const volumes = [source];
  if (destination && destination.volume !== source.volume)
    volumes.push(destination);
  const disk = volumes.map((v) => {
    const writesHere =
      (v.volume === source.volume && downloadBytes > 0) ||
      (v.volume === destination?.volume && copyBytes > 0);
    const requiredBytes = writesHere ? required + marginBytes : 0;
    return {
      ...v,
      downloadBytes: v.volume === source.volume ? downloadBytes : 0,
      copyBytes: v.volume === destination?.volume ? copyBytes : 0,
      marginBytes: writesHere ? marginBytes : 0,
      requiredBytes,
      shortfallBytes: Math.max(0, requiredBytes - v.availableBytes),
    };
  });
  if (disk.some((v) => v.shortfallBytes))
    fail("INSUFFICIENT_SPACE", JSON.stringify(disk));
  return disk;

  async function readVolume(file: string) {
    const v = await provider.volume(file);
    if (
      v.availableBytes === null ||
      !Number.isSafeInteger(v.availableBytes) ||
      v.availableBytes < 0
    )
      fail("CAPACITY_UNKNOWN", file);
    const fs = await statfs(file, { bigint: true });
    return {
      ...v,
      availableBytes: v.availableBytes,
      statfsAvailableBytes: Number(fs.bavail * fs.bsize),
    };
  }
}
