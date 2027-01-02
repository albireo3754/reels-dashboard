import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ICloudDownload } from "../../src/backend/publishing/icloud-download";
import {
  type DriveProvider,
  type DriveStatus,
} from "../../src/domain/publishing/icloud-download";

const margin = 5 * 1024 ** 3;
const local = {
  directory: false,
  package: false,
  ubiquitous: true,
  dataless: false,
  downloading: false,
  requested: false,
  currency: "current",
} satisfies DriveStatus;
const remote = {
  ...local,
  dataless: true,
  currency: "remote",
} satisfies DriveStatus;
async function fixture(t: TestContext) {
  const home = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "drive-dl-")),
  );
  const root = path.join(home, "Drive"),
    userData = path.join(home, "app"),
    folder = path.join(root, "합성 day");
  await mkdir(folder, { recursive: true });
  await mkdir(userData);
  t.after(() => rm(home, { recursive: true, force: true }));
  const dest = path.join(home, "Movies", "analysis");
  const inspected: string[] = [],
    requests: string[] = [];
  const states = new Map<string, DriveStatus>();
  const provider: DriveProvider = {
    async inspect(p) {
      inspected.push(p);
      return (
        states.get(p) ?? { ...local, directory: (await stat(p)).isDirectory() }
      );
    },
    async request(p) {
      requests.push(p);
      states.set(p, local);
      return local;
    },
    async volume() {
      return {
        volume: "v",
        local: true,
        ubiquitous: false,
        availableBytes: margin * 2,
      };
    },
  };
  const options = {
    root,
    userData,
    home,
    provider,
    pollMs: 2,
    timeoutMs: 3000,
    metadataGraceMs: 40,
  };
  const service = new ICloudDownload(options);
  t.after(() => service.dispose());
  const file = async (
    name: string,
    value = "synthetic",
    status = local as DriveStatus,
  ) => {
    const p = path.join(folder, name);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, value);
    states.set(p, status);
    return p;
  };
  return {
    root,
    home,
    folder,
    dest,
    userData,
    service,
    options,
    provider,
    states,
    requests,
    inspected,
    file,
  };
}
async function finish(service: ICloudDownload, jobId: string) {
  for (let i = 0; i < 500; i++) {
    const job = service.get({ jobId });
    if (job.finishedAt) return job;
    await delay(5);
  }
  throw Error("job did not finish");
}

test("ten explicit files hydrate only missing items and never inspect siblings; reconnect and reuse local copies", async (t) => {
  const f = await fixture(t);
  const paths: string[] = [];
  for (let i = 0; i < 10; i++)
    paths.push(await f.file(i + ".mov", "origin-" + i, i < 5 ? remote : local));
  await f.file("unselected", "untouched", remote);
  await symlink("/unrelated", path.join(f.folder, "unselected-link"));
  const input = { paths, recursive: false, localCopy: { directory: f.dest } };
  const [a, b] = await Promise.all([
    f.service.start(input),
    f.service.start({ ...input, paths: [...paths].reverse() }),
  ]);
  assert.equal(a.jobId, b.jobId);
  assert.equal(b.reused, true);
  const job = await finish(f.service, a.jobId);
  assert.equal(job.state, "succeeded", JSON.stringify(job));
  assert.deepEqual(job.totals, {
    files: 10,
    downloaded: 5,
    alreadyLocal: 5,
    copied: 10,
    logicalBytes: 80,
    failed: 0,
  });
  assert.equal(f.requests.length, 5);
  assert.ok(f.inspected.every((p) => paths.includes(p)));
  assert.equal(
    f.service.get({ jobId: a.jobId, offset: 2, limit: 2 }).nextOffset,
    4,
  );
  assert.equal(await readFile(path.join(f.dest, "2.mov"), "utf8"), "origin-2");
  const restart = new ICloudDownload(f.options);
  const again = await finish(restart, (await restart.start(input)).jobId);
  assert.equal(again.state, "succeeded");
  assert.ok(again.files.every((file) => file.copyState === "reused"));
  assert.equal(f.requests.length, 5);
  assert.deepEqual((await restart.list()).copies, [again.copy]);
  const id = again.copy!.copyId;
  assert.equal((await restart.cleanup(id)).removedFiles, 10);
  assert.equal((await restart.cleanup(id)).state, "alreadyRemoved");
  assert.equal(await readFile(paths[2], "utf8"), "origin-2");
  assert.equal(
    (await stat(path.join(f.userData, "icloud-download-copies.json"))).mode &
      0o777,
    0o600,
  );
});

test("preflight rejects root, sibling, overlapping, special and linked paths before any request", async (t) => {
  const f = await fixture(t);
  const p = await f.file("a", "A", remote);
  for (const paths of [
    [f.root],
    [f.root + "-other/a"],
    [f.folder, p],
    [p, p],
    [p + "/../a"],
  ])
    await assert.rejects(f.service.start({ paths, recursive: true }));
  assert.deepEqual(f.inspected, []);
  await symlink(f.folder, path.join(f.root, "alias"));
  await assert.rejects(
    f.service.start({
      paths: [path.join(f.root, "alias/a")],
      recursive: false,
    }),
  );
  await symlink(p, path.join(f.folder, "link"));
  await assert.rejects(f.service.start({ paths: [f.folder], recursive: true }));
  assert.deepEqual(f.requests, []);
  assert.deepEqual(await readdir(f.userData), []);
});

// A name typed in one Unicode form opens the file stored in the other only on macOS file systems.
const macOnly = process.platform === "darwin" ? {} : { skip: "needs a file system that treats NFC and NFD names as one" };

test("folder depth, relative layout, Korean canonical spelling, and empty selection", macOnly, async (t) => {
  const f = await fixture(t);
  const p = await f.file("영상.mov".normalize("NFD"));
  await f.file("sub/b");
  const direct = await finish(
    f.service,
    (await f.service.start({ paths: [f.folder], recursive: false })).jobId,
  );
  assert.equal(direct.totals.files, 1);
  const selected = await finish(
    f.service,
    (await f.service.start({ paths: [p.normalize("NFC")], recursive: false }))
      .jobId,
  );
  assert.equal(selected.state, "succeeded");
  const all = await finish(
    f.service,
    (
      await f.service.start({
        paths: [f.folder],
        recursive: true,
        localCopy: {},
      })
    ).jobId,
  );
  assert.equal(all.state, "succeeded", JSON.stringify(all));
  assert.equal(
    await readFile(path.join(all.copy!.directory, "sub/b"), "utf8"),
    "synthetic",
  );
  await f.service.cleanup(all.copy!.copyId);
  const empty = path.join(f.root, "empty");
  await mkdir(empty);
  assert.equal(
    (
      await finish(
        f.service,
        (await f.service.start({ paths: [empty], recursive: true })).jobId,
      )
    ).totals.files,
    0,
  );
});

test("capacity includes hydration plus analysis output and 5 GiB even across distinct volumes", async (t) => {
  const f = await fixture(t);
  const p = await f.file("a.mov", "1234", remote);
  let availableBytes = margin + 7;
  f.provider.volume = async (p) => ({
    volume: p === f.root ? "cloud" : "other",
    ubiquitous: false,
    local: true,
    availableBytes,
  });
  const input = {
    paths: [p],
    recursive: false,
    localCopy: { directory: f.dest },
  };
  await assert.rejects(f.service.start(input), (error) =>
    (error as Error).message.includes('"shortfallBytes":1'),
  );
  assert.deepEqual(f.requests, []);
  await assert.rejects(stat(f.dest), { code: "ENOENT" });
  availableBytes++;
  const accepted = await f.service.start(input);
  assert.equal(accepted.disk.length, 2);
  assert.equal(accepted.disk[0].requiredBytes, margin + 8);
  assert.equal((await finish(f.service, accepted.jobId)).state, "succeeded");
});

test("in-flight native requests join, cancellation releases polling without blocking quit", async (t) => {
  const f = await fixture(t);
  const p = await f.file("pending", "A", { ...remote, downloading: true });
  const other = await f.file("next");
  const { jobId } = await f.service.start({ paths: [p], recursive: false });
  assert.equal(f.service.busy, false);
  await assert.rejects(
    f.service.start({ paths: [other], recursive: false }),
    new RegExp("DOWNLOAD_BUSY.*" + jobId),
  );
  const cancelled = await f.service.cancel(jobId);
  assert.equal(cancelled.state, "cancelled");
  assert.deepEqual(f.requests, []);
  assert.equal(
    (
      await finish(
        f.service,
        (await f.service.start({ paths: [other], recursive: false })).jobId,
      )
    ).state,
    "succeeded",
  );
});

test("provider can replace inode while hydrating and defer currency after clearing dataless", async (t) => {
  const f = await fixture(t);
  const p = await f.file("replace.mov", "old", remote);
  let polled = 0;
  f.provider.request = async () => {
    const old = await lstat(p);
    const replacement = path.join(f.folder, "replacement");
    await writeFile(replacement, "new");
    await rename(replacement, p);
    assert.notEqual((await lstat(p)).ino, old.ino);
    f.provider.inspect = async () =>
      ++polled === 1 ? { ...remote, dataless: false } : local;
    return remote;
  };
  const job = await finish(
    f.service,
    (await f.service.start({ paths: [p], recursive: false, localCopy: {} }))
      .jobId,
  );
  assert.equal(job.state, "succeeded", JSON.stringify(job));
  assert.ok(polled >= 2);
  assert.equal(await readFile(job.files[0].copyPath!, "utf8"), "new");
});

test("persistent metadata conflict, provider error and failure while reserving disk are visible", async (t) => {
  const f = await fixture(t);
  const lag = await f.file("lag", "A", { ...remote, dataless: false });
  const denied = await f.file("denied", "B", {
    ...remote,
    downloadError: "offline",
  });
  const ok = await f.file("local");
  const job = await finish(
    f.service,
    (await f.service.start({ paths: [lag, denied, ok], recursive: false }))
      .jobId,
  );
  assert.equal(job.state, "partial");
  assert.deepEqual(
    new Set(job.files.map((r) => r.error?.code)),
    new Set(["STATE_UNKNOWN", "PROVIDER_ERROR", undefined]),
  );
  assert.deepEqual(f.requests, []);
  const p = await f.file("changed-space", "A", remote);
  let n = 0;
  f.provider.volume = async () => ({
    volume: "v",
    local: true,
    ubiquitous: false,
    availableBytes: ++n === 1 ? margin + 1 : 0,
  });
  const failed = await finish(
    f.service,
    (await f.service.start({ paths: [p], recursive: false })).jobId,
  );
  assert.equal(failed.error?.code, "INSUFFICIENT_SPACE");
  assert.deepEqual(f.requests, []);
});

test("foreign directory, changed copy, foreign entries and symlink block cleanup before removing any file", async (t) => {
  const f = await fixture(t);
  const paths = [await f.file("a"), await f.file("b")];
  await mkdir(f.dest, { recursive: true });
  const input = { paths, recursive: false, localCopy: { directory: f.dest } };
  await assert.rejects(f.service.start(input), /COPY_CONFLICT/);
  await rm(f.dest, { recursive: true });
  const job = await finish(f.service, (await f.service.start(input)).jobId);
  const id = job.copy!.copyId;
  const foreign = path.join(f.dest, "foreign");
  await writeFile(foreign, "mine");
  await assert.rejects(f.service.cleanup(id));
  await unlink(foreign);
  await symlink(paths[0], foreign);
  await assert.rejects(f.service.cleanup(id));
  await unlink(foreign);
  await writeFile(path.join(f.dest, "b"), "changed");
  await assert.rejects(f.service.cleanup(id), /COPY_CONFLICT/);
  assert.equal(await readFile(path.join(f.dest, "a"), "utf8"), "synthetic");
  assert.equal(await readFile(paths[1], "utf8"), "synthetic");
});

test("Drive deadlines stop observing; a stalled native call prevents new submissions during backoff", async (t) => {
  const f = await fixture(t);
  const p = await f.file("pending", "A", { ...remote, downloading: true });
  const service = new ICloudDownload({ ...f.options, timeoutMs: 20 });
  const stalled = await finish(
    service,
    (await service.start({ paths: [p], recursive: false })).jobId,
  );
  assert.equal(stalled.error?.code, "DOWNLOAD_TIMEOUT");
  assert.deepEqual(f.requests, []);
  f.provider.inspect = async () => {
    throw Object.assign(new Error("native timed out"), {
      code: "NATIVE_TIMEOUT",
    });
  };
  await assert.rejects(service.start({ paths: [p], recursive: false }), {
    code: "NATIVE_TIMEOUT",
  });
  await assert.rejects(service.start({ paths: [p], recursive: false }), {
    code: "DOWNLOAD_BUSY",
  });
});

test("refuse remote destination, unknown capacity and a copy inside the source tree before creating a folder", async (t) => {
  const f = await fixture(t);
  const p = await f.file("a", "bytes", remote);
  const input = {
    paths: [p],
    recursive: false,
    localCopy: { directory: f.dest },
  };
  f.provider.volume = async (p) => ({
    volume: "v",
    local: p === f.root,
    ubiquitous: false,
    availableBytes: margin * 2,
  });
  await assert.rejects(f.service.start(input), /COPY_LOCATION/);
  await assert.rejects(
    f.service.start({
      ...input,
      localCopy: { directory: path.join(f.folder, "copies") },
    }),
    /COPY_LOCATION/,
  );
  f.provider.volume = async () => ({
    volume: "v",
    local: true,
    ubiquitous: false,
    availableBytes: null,
  });
  await assert.rejects(f.service.start(input), /CAPACITY_UNKNOWN/);
  await assert.rejects(stat(f.dest), { code: "ENOENT" });
  assert.deepEqual(f.requests, []);
});

test("stale requested flag and stale currency still submit once, then accept an inode replaced during inspect", async (t) => {
  const f = await fixture(t);
  const wallClock = Date.now.bind(Date);
  let elapsed = 0;
  t.mock.method(Date, "now", () => wallClock() + elapsed);
  const p = await f.file("race", "old", {
    ...remote,
    requested: true,
    currency: "current",
  });
  let calls = 0,
    replacement = false;
  f.provider.request = async () => {
    calls++;
    return remote;
  };
  const inspect = f.provider.inspect;
  let lag = 0;
  f.provider.inspect = async (path) => {
    if (!calls) return inspect(path);
    if (++lag <= 7) {
      elapsed += 9_000;
      return { ...remote, dataless: false };
    }
    if (!replacement) {
      replacement = true;
      const tmp = p + ".new";
      await writeFile(tmp, "new");
      await rename(tmp, p);
    }
    return local;
  };
  const svc = new ICloudDownload({
    ...f.options,
    metadataGraceMs: undefined,
    timeoutMs: 120_000,
  });
  const job = await finish(
    svc,
    (
      await svc.start({
        paths: [p],
        recursive: false,
        localCopy: { directory: f.dest + "//" },
      })
    ).jobId,
  );
  assert.equal(job.state, "succeeded", JSON.stringify(job));
  assert.equal(calls, 1);
  assert.ok(lag >= 9);
  assert.equal(job.copy?.directory, f.dest);
  assert.equal(await readFile(job.files[0].copyPath!, "utf8"), "new");
});

test("registered folders cannot overlap and cleanup forgets a manually removed folder", async (t) => {
  const f = await fixture(t);
  const paths = [await f.file("a")];
  const start = (directory: string) =>
    f.service.start({ paths, recursive: false, localCopy: { directory } });
  const job = await finish(f.service, (await start(f.dest)).jobId);
  const id = job.copy!.copyId;
  for (const d of [path.join(f.dest, "sub"), path.dirname(f.dest)])
    await assert.rejects(start(d), { code: "COPY_CONFLICT" });
  assert.equal((await f.service.list()).jobs.length, 1);
  await rm(f.dest, { recursive: true });
  const result = await f.service.cleanup(id);
  assert.deepEqual(result, {
    copyId: id,
    directory: f.dest,
    state: "alreadyRemoved",
    removedFiles: 0,
    removedBytes: 0,
  });
  assert.deepEqual((await f.service.list()).copies, []);
  const next = await finish(f.service, (await start(f.dest)).jobId);
  assert.notEqual(next.copy?.copyId, id);
});

test("rehydration reuses the registered copy, charges zero copy bytes and refreshes its source identity", async (t) => {
  const f = await fixture(t);
  const p = await f.file("한글.mov", "first");
  const input = {
    paths: [p],
    recursive: false,
    localCopy: { directory: f.dest },
  };
  const first = await finish(f.service, (await f.service.start(input)).jobId);
  const dest = first.files[0].copyPath!;
  const receipt = path.join(f.userData, "icloud-download-copies.json");
  const ledger = JSON.parse(await readFile(receipt, "utf8"));
  ledger[0].files[0].sourcePath = p.normalize("NFD");
  await writeFile(receipt, JSON.stringify(ledger));
  const previous = await stat(dest, { bigint: true });
  f.states.set(p, remote);
  f.provider.request = async () => {
    await writeFile(p + ".tmp", "first");
    await rename(p + ".tmp", p);
    f.states.set(p, local);
    return local;
  };
  const restart = new ICloudDownload(f.options);
  const start = await restart.start(input);
  assert.equal(start.disk[0].copyBytes, 0);
  const next = await finish(restart, start.jobId);
  assert.equal(next.state, "succeeded", JSON.stringify(next));
  assert.equal(next.files[0].copyState, "reused");
  assert.equal(next.files[0].copiedBytes, 5);
  assert.equal((await stat(dest, { bigint: true })).ino, previous.ino);
  assert.equal(
    JSON.parse(await readFile(receipt, "utf8"))[0].files[0].source.ino,
    String((await stat(p, { bigint: true })).ino),
  );
  await writeFile(p, "longer");
  await assert.rejects(restart.start(input), { code: "SOURCE_CHANGED" });
});

test("a native timeout received during cancellation still applies backoff", async (t) => {
  const f = await fixture(t);
  const p = await f.file("stalled", "data", remote);
  let enter!: () => void;
  let rejectRequest!: (error: Error) => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  f.provider.request = () =>
    new Promise<DriveStatus>((_, reject) => {
      rejectRequest = reject;
      enter();
    });
  const { jobId } = await f.service.start({ paths: [p], recursive: false });
  await entered;
  const cancellation = f.service.cancel(jobId);
  rejectRequest(
    Object.assign(new Error("timeout"), { code: "NATIVE_TIMEOUT" }),
  );
  assert.equal((await cancellation).state, "cancelled");
  await assert.rejects(f.service.start({ paths: [p], recursive: false }), {
    code: "DOWNLOAD_BUSY",
  });
});

test("cancelling a live copy removes its partial file and dispose waits for cleanup", async (t) => {
  const f = await fixture(t);
  const p = await f.file("large");
  await truncate(p, 64 * 1024 ** 2);
  const { jobId } = await f.service.start({
    paths: [p],
    recursive: false,
    localCopy: { directory: f.dest },
  });
  let began = false;
  for (let attempt = 0; attempt < 3000 && !began; attempt++) {
    for (const name of await readdir(f.dest)) {
      if (name.startsWith(".partial-"))
        began = (await stat(path.join(f.dest, name))).size > 0;
    }
    if (!began) await delay(1);
  }
  assert.ok(began, "observed bytes written to the staging file");
  assert.equal(f.service.busy, true);
  const cancelled = await f.service.cancel(jobId);
  assert.equal(cancelled.state, "cancelled");
  assert.deepEqual(await readdir(f.dest), []);
  let cleaned = false;
  const cleanup = f.service.cleanup(cancelled.copy!.copyId).then(() => {
    cleaned = true;
  });
  await f.service.dispose();
  assert.equal(cleaned, true);
  await cleanup;
  await assert.rejects(stat(f.dest), { code: "ENOENT" });
  assert.equal((await stat(p)).size, 64 * 1024 ** 2);
});

test("default destinations distinguish same-name files and unused volumes report zero write bytes", async (t) => {
  const f = await fixture(t);
  const paths = [await f.file("one/a.mov"), await f.file("two/a.mov")];
  f.provider.volume = async (p) => ({
    volume: p === f.root ? "drive" : "copies",
    availableBytes: margin * 2,
    local: true,
    ubiquitous: false,
  });
  const copies: string[] = [];
  for (const p of paths) {
    const start = await f.service.start({
      paths: [p],
      recursive: false,
      localCopy: {},
    });
    const drive = start.disk.find((v) => v.volume === "drive")!;
    assert.deepEqual(
      [
        drive.copyBytes,
        drive.downloadBytes,
        drive.requiredBytes,
        drive.marginBytes,
      ],
      [0, 0, 0, 0],
    );
    const job = await finish(f.service, start.jobId);
    copies.push(job.copy!.directory);
    assert.equal(job.state, "succeeded");
  }
  assert.notEqual(copies[0], copies[1]);
});

test("preflight pins the resident version if the provider replaces the file during the first inspection", async (t) => {
  const f = await fixture(t);
  const p = await f.file("preflight.mov", "old");
  const inspect = f.provider.inspect;
  let first = true;
  f.provider.inspect = async (file) => {
    if (first) {
      first = false;
      await writeFile(p + ".new", "new");
      await rename(p + ".new", p);
    }
    return inspect(file);
  };
  const result = await finish(
    f.service,
    (await f.service.start({ paths: [p], recursive: false, localCopy: {} }))
      .jobId,
  );
  assert.equal(result.state, "succeeded");
  assert.equal(await readFile(result.files[0].copyPath!, "utf8"), "new");
});
