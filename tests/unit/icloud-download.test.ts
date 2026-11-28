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
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ICloudDownload } from "../../src/features/content-library";
import {
  type DriveProvider,
  type DriveStatus,
} from "../../src/shared/icloud-download";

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

test("folder depth, relative layout, Korean canonical spelling, and empty selection", async (t) => {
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
    await readFile(
      path.join(all.copy!.directory, path.basename(f.folder), "sub/b"),
      "utf8",
    ),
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
  const p = await f.file("pending", "A", { ...remote, requested: true });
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
