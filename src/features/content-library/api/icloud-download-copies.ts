import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  opendir,
  rmdir,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import {
  isMissing,
  readJsonFile,
  writeJsonAtomic,
} from "../../../shared/node/fs";
import {
  checked,
  existingAncestor,
  fail,
  normalized,
  sameFile,
  sameId,
  signature,
  within,
  type Signature,
  type SelectedFile,
} from "./icloud-download-paths";

const relativeName = z
  .string()
  .min(1)
  .refine(
    (s) =>
      !path.isAbsolute(s) &&
      s.split("/").every((part) => part && part !== "." && part !== ".."),
  );
const stamp = z.object({
  dev: z.string(),
  ino: z.string(),
  size: z.number(),
  mtime: z.string(),
  directory: z.boolean(),
});
const entrySchema = z.object({
  copyId: z.uuid(),
  directory: z.string().startsWith("/"),
  key: z.string(),
  createdAt: z.string(),
  root: stamp,
  state: z.enum(["owned", "deleting", "removed"]),
  folders: z.array(z.object({ relative: relativeName, stamp })),
  files: z.array(
    z.object({
      relative: relativeName,
      sourcePath: z.string(),
      source: stamp,
      stamp,
      sha256: z.string(),
    }),
  ),
});
type Entry = z.infer<typeof entrySchema>;
function conflict(detail: string): never {
  return fail("COPY_CONFLICT", detail);
}
async function optionalStamp(file: string) {
  try {
    return await checked(file);
  } catch (e) {
    if (!isMissing(e)) throw e;
    // A dangling link is an existing, unmanaged entry.
    const link = await lstat(file).catch((error) => {
      if (!isMissing(error)) throw error;
    });
    if (link) fail("UNSAFE_PATH", file);
    return null;
  }
}
export class DownloadCopies {
  private readonly ledger: string;
  constructor(
    userData: string,
    private home: string,
    private cloud: string,
  ) {
    this.ledger = path.join(userData, "icloud-download-copies.json");
  }
  private read() {
    return readJsonFile(
      this.ledger,
      (data) => z.array(entrySchema).parse(data),
      () => [],
    );
  }
  private async save(entry: Entry) {
    const entries = (await this.read()).filter(
      (e) => e.copyId !== entry.copyId,
    );
    await writeJsonAtomic(this.ledger, [...entries, entry], { mode: 0o600 });
  }
  async list() {
    return (await this.read())
      .filter((e) => e.state !== "removed")
      .map(({ copyId, directory }) => ({ copyId, directory }));
  }
  async plan(directory: string, key: string) {
    const parent = await this.location(directory);
    const entries = (await this.read()).filter((e) => e.state !== "removed");
    const folded = normalized(directory).toLowerCase();
    for (const existing of entries) {
      const other = normalized(existing.directory).toLowerCase();
      if (within(other, folded) || within(folded, other)) conflict(directory);
    }
    const entry = entries.find(
      (e) => normalized(e.directory) === normalized(directory),
    );
    if (entry) {
      if (entry.key !== key || entry.state !== "owned") conflict(directory);
      await this.verify(entry);
    } else if (await optionalStamp(directory)) conflict(directory);
    return { parent, entry };
  }
  private async location(directory: string) {
    const excluded = [
      this.cloud,
      path.join(this.home, "Library/Mobile Documents"),
      path.join(this.home, "Library/CloudStorage"),
    ];
    if (
      directory !== path.resolve(directory) ||
      excluded.some(
        (p) =>
          normalized(directory).toLowerCase() === normalized(p).toLowerCase() ||
          within(p.toLowerCase(), directory.toLowerCase()),
      )
    )
      fail("COPY_LOCATION", directory);
    const parent = await existingAncestor(path.dirname(directory));
    if (!(await checked(parent)).directory) fail("COPY_LOCATION", directory);
    return parent;
  }
  async create(directory: string, key: string) {
    await this.location(directory);
    await mkdir(path.dirname(directory), { recursive: true, mode: 0o700 });
    await checked(path.dirname(directory));
    await mkdir(directory, { mode: 0o700 });
    const entry: Entry = {
      copyId: randomUUID(),
      directory,
      key,
      createdAt: new Date().toISOString(),
      root: await checked(directory),
      state: "owned",
      files: [],
      folders: [],
    };
    await this.save(entry);
    return entry;
  }
  private async root(entry: Entry) {
    if (!sameId(entry.root, await checked(entry.directory)))
      conflict(entry.directory);
  }
  async reusable(entry: Entry, f: SelectedFile) {
    const old = entry.files.find((x) => x.relative === f.relative);
    if (!old) return;
    await this.root(entry);
    if (
      normalized(old.sourcePath) !== normalized(f.source) ||
      !sameFile(
        old.stamp,
        await checked(path.join(entry.directory, f.relative)),
      )
    )
      conflict(f.relative);
    if (old.source.size !== f.original.size) fail("SOURCE_CHANGED", f.source);
    return old;
  }
  async reuse(
    entry: Entry,
    f: SelectedFile,
    source: Signature,
    hydrated: boolean,
  ) {
    const old = await this.reusable(entry, f);
    if (!old) return false;
    if (!sameFile(old.source, source)) {
      if (
        !hydrated ||
        old.source.dev !== source.dev ||
        old.source.size !== source.size
      )
        fail("SOURCE_CHANGED", f.source);
      old.sourcePath = normalized(f.source);
      old.source = source;
      await this.save(entry);
    }
    return true;
  }
  async copy(
    entry: Entry,
    file: SelectedFile,
    resident: Signature,
    signal: AbortSignal,
    progress: (bytes: number) => void,
  ) {
    await this.root(entry);
    let dir = entry.directory;
    for (const component of file.relative.split("/").slice(0, -1)) {
      dir = path.join(dir, component);
      const relative = path.relative(entry.directory, dir);
      const known = entry.folders.find((x) => x.relative === relative);
      if (known) {
        if (!sameId(known.stamp, await checked(dir))) conflict(dir);
      } else {
        await mkdir(dir, { mode: 0o700 });
        entry.folders.push({ relative, stamp: await checked(dir) });
        await this.save(entry);
      }
    }
    const dirStamp = await checked(dir);
    const temporary = path.join(dir, ".partial-" + randomUUID());
    const destination = path.join(entry.directory, file.relative);
    const source = await open(
      file.source,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let owned: Signature | undefined;
    try {
      const before = await source.stat({ bigint: true });
      if (
        String(before.ino) !== resident.ino ||
        String(before.dev) !== resident.dev ||
        !sameFile(resident, await checked(file.source))
      )
        fail("SOURCE_CHANGED", file.source);
      signal.throwIfAborted();
      const output = await open(temporary, "wx", 0o600);
      const idle = new AbortController();
      const timer = setTimeout(
        () =>
          idle.abort(
            new Error("COPY_TIMEOUT: no copy progress for two minutes"),
          ),
        120_000,
      );
      const hash = createHash("sha256");
      let bytes = 0;
      try {
        owned = await signature(temporary);
        const tap = new Transform({
          transform(chunk, _encoding, callback) {
            hash.update(chunk);
            callback(null, chunk);
          },
        });
        const writer = output.createWriteStream();
        const report = () => {
          if (writer.bytesWritten > bytes) {
            bytes = writer.bytesWritten;
            progress(bytes);
            timer.refresh();
          }
        };
        const reader = source.createReadStream({ autoClose: false });
        const ticker = setInterval(report, 250);
        try {
          await pipeline(reader, tap, writer, {
            signal: AbortSignal.any([signal, idle.signal]),
          });
          report();
          const after = await source.stat({ bigint: true });
          if (
            after.dev !== before.dev ||
            after.ino !== before.ino ||
            after.size !== before.size ||
            after.mtimeNs !== before.mtimeNs
          )
            fail("SOURCE_CHANGED", file.source);
        } catch (e) {
          if (idle.signal.aborted) throw idle.signal.reason;
          throw e;
        } finally {
          clearInterval(ticker);
          reader.destroy();
        }
      } finally {
        clearTimeout(timer);
        await output.close();
      }
      const staged = await checked(temporary);
      if (
        !sameId(owned!, staged) ||
        staged.size !== resident.size ||
        bytes !== resident.size ||
        !sameFile(resident, await checked(file.source)) ||
        !sameId(file.parent, await checked(path.dirname(file.source)))
      )
        fail("SOURCE_CHANGED", file.source);
      await this.root(entry);
      if (!sameId(dirStamp, await checked(dir))) conflict(dir);
      signal.throwIfAborted();
      await link(temporary, destination); // atomic publication, EEXIST preserves a foreign file
      entry.files.push({
        relative: file.relative,
        sourcePath: normalized(file.source),
        source: resident,
        stamp: staged,
        sha256: hash.digest("hex"),
      });
      await this.save(entry);
    } finally {
      await source.close();
      if (owned) {
        const parent = await optionalStamp(dir);
        if (parent && sameId(dirStamp, parent)) {
          const staged = await optionalStamp(temporary);
          if (staged && sameId(owned, staged))
            await unlink(temporary).catch((error) => {
              if (!isMissing(error)) throw error;
            });
        }
      }
    }
  }
  private async verify(entry: Entry) {
    await this.location(entry.directory);
    await this.root(entry);
    const files = new Map(entry.files.map((f) => [f.relative, f.stamp]));
    const folders = new Map(entry.folders.map((d) => [d.relative, d.stamp]));
    const walk = async (dir: string) => {
      const stream = await opendir(dir);
      for await (const child of stream) {
        const file = path.join(dir, child.name);
        const relative = normalized(path.relative(entry.directory, file));
        const current = await checked(file);
        const expected = (current.directory ? folders : files).get(relative);
        if (
          !expected ||
          !(current.directory
            ? sameId(current, expected)
            : sameFile(current, expected))
        )
          conflict(relative);
        if (current.directory) {
          folders.delete(relative);
          await walk(file);
        } else files.delete(relative);
      }
    };
    await walk(entry.directory);
    if (entry.state !== "deleting" && (files.size || folders.size))
      conflict("registered items missing");
  }
  async cleanup(copyId: string) {
    const entry = (await this.read()).find((e) => e.copyId === copyId);
    if (!entry) fail("COPY_NOT_FOUND", copyId);
    let removedFiles = 0,
      removedBytes = 0;
    const result = (state: string) => ({
      copyId,
      directory: entry.directory,
      state,
      removedFiles,
      removedBytes,
    });
    if (entry.state === "removed") return result("alreadyRemoved");
    await this.location(entry.directory);
    if (!(await optionalStamp(entry.directory))) {
      entry.state = "removed";
      await this.save(entry);
      return result("alreadyRemoved");
    }
    await this.verify(entry);
    entry.state = "deleting";
    await this.save(entry);
    for (const f of entry.files) {
      await this.root(entry);
      const file = path.join(entry.directory, f.relative);
      const current = await optionalStamp(file);
      if (!current) continue;
      if (!sameFile(current, f.stamp)) conflict(file);
      await unlink(file);
      removedFiles++;
      removedBytes += current.size;
    }
    for (const d of [...entry.folders].reverse()) {
      const folder = path.join(entry.directory, d.relative);
      const current = await optionalStamp(folder);
      if (!current) continue;
      if (!sameId(current, d.stamp)) conflict(folder);
      await rmdir(folder);
    }
    await this.root(entry);
    await rmdir(entry.directory);
    entry.state = "removed";
    await this.save(entry);
    return result("removed");
  }
}
