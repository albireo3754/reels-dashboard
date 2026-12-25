import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  downloadStartInput,
  type DownloadStart,
  type DriveProvider,
  type DriveStatus,
} from "../../../domain/publishing/icloud-download";
import { DownloadCopies } from "./icloud-download-copies";
import {
  checked,
  diskBudget,
  fail,
  normalized,
  sameFile,
  sameId,
  selectFiles,
  type SelectedFile,
} from "./icloud-download-paths";

type JobState =
  | "preflighting"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "cancelled";
type Issue = { code: string; message: string; retryable: boolean };
type Disk = Awaited<ReturnType<typeof diskBudget>>;
type Copy = Awaited<ReturnType<DownloadCopies["create"]>>;
interface Item {
  sourcePath: string;
  sizeBytes: number;
  currency: DriveStatus["currency"];
  hydration:
    | "queued"
    | "requested"
    | "downloading"
    | "alreadyLocal"
    | "downloaded"
    | "failed"
    | "cancelled";
  residentBytes: number | null;
  copyState:
    | "disabled"
    | "pending"
    | "copying"
    | "copied"
    | "reused"
    | "failed"
    | "cancelled";
  copiedBytes: number;
  copyPath: string | null;
  error: Issue | null;
}
interface Job {
  jobId: string;
  state: JobState;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  files: Item[];
  disk: Disk;
  copy: { copyId: string; directory: string } | null;
  error: Issue | null;
}
const now = () => new Date().toISOString();
function issue(e: unknown): Issue {
  const message = e instanceof Error ? e.message : String(e);
  const code =
    (e as NodeJS.ErrnoException)?.code ??
    /^([A-Z_]+):/.exec(message)?.[1] ??
    "DOWNLOAD_FAILED";
  return {
    code,
    message,
    retryable: [
      "DOWNLOAD_TIMEOUT",
      "COPY_TIMEOUT",
      "NATIVE_TIMEOUT",
      "DOWNLOAD_FAILED",
      "INSUFFICIENT_SPACE",
      "ENOSPC",
      "STATE_UNKNOWN",
      "PROVIDER_ERROR",
    ].includes(code),
  };
}
const resident = (s: DriveStatus) =>
  !s.dataless && s.currency !== "remote" && !s.downloading;
const summary = ({
  jobId,
  state,
  createdAt,
  updatedAt,
  finishedAt,
  error,
  copy,
}: Job) => ({ jobId, state, createdAt, updatedAt, finishedAt, error, copy });

export class ICloudDownload {
  private readonly jobs = new Map<string, Job>();
  private active?: {
    key: string;
    job: Job;
    controller: AbortController;
    ready: Promise<void>;
    done?: Promise<void>;
  };
  private readonly copies: DownloadCopies;
  private writing = false;
  private cleaning?: ReturnType<DownloadCopies["cleanup"]>;
  private closing = false;
  private nativeRetryAt = 0;
  constructor(
    private options: {
      root: string;
      home: string;
      userData: string;
      provider: DriveProvider;
      pollMs?: number;
      timeoutMs?: number;
      metadataGraceMs?: number;
    },
  ) {
    this.copies = new DownloadCopies(
      options.userData,
      options.home,
      options.root,
    );
  }
  get busy() {
    return this.writing;
  }
  async list() {
    return {
      jobs: [...this.jobs.values()].reverse().map(summary),
      copies: await this.copies.list(),
    };
  }
  private result(job: Job, reused: boolean) {
    return { jobId: job.jobId, state: job.state, reused, disk: job.disk };
  }
  async start(value: DownloadStart) {
    const input = downloadStartInput.parse(value);
    const paths = input.paths.map((p) => normalized(path.resolve(p))).sort();
    const digest = createHash("sha256")
      .update(JSON.stringify([paths, input.recursive]))
      .digest("hex");
    const name =
      paths.length === 1
        ? Array.from(path.basename(paths[0])).slice(0, 48).join("") +
          "-" +
          digest.slice(0, 16)
        : digest.slice(0, 16);
    const directory = input.localCopy
      ? normalized(
          path.resolve(
            input.localCopy.directory ??
              path.join(this.options.home, "Movies/reels-analysis", name),
          ),
        )
      : null;
    const key = JSON.stringify([digest, directory]);
    if (this.active?.key === key) {
      const existing = this.active;
      await existing.ready;
      return this.result(existing.job, true);
    }
    this.assertIdle();
    if (Date.now() < this.nativeRetryAt)
      fail("DOWNLOAD_BUSY", "Drive helper is cooling down after a timeout");
    const job: Job = {
      jobId: randomUUID(),
      state: "preflighting",
      createdAt: now(),
      updatedAt: now(),
      finishedAt: null,
      files: [],
      disk: [],
      copy: null,
      error: null,
    };
    this.jobs.set(job.jobId, job);
    const controller = new AbortController();
    const active: NonNullable<typeof this.active> = {
      key,
      job,
      controller,
      ready: Promise.resolve(),
    };
    this.active = active;
    active.ready = (async () => {
      const { files, root } = await selectFiles(
        this.options.root,
        input,
        this.options.provider,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      const plan = directory ? await this.copies.plan(directory, key) : null;
      let copy = plan?.entry;
      const reusable = new Set<string>();
      if (copy) {
        const selected = new Map(
          files.map((f) => [f.relative, normalized(f.source)]),
        );
        if (
          copy.files.some(
            (f) => selected.get(f.relative) !== normalized(f.sourcePath),
          )
        )
          fail(
            "COPY_CONFLICT",
            "registered files are outside the current selection",
          );
        for (const file of files)
          if (await this.copies.reusable(copy, file)) reusable.add(file.source);
      }
      job.files = files.map((f) => ({
        sourcePath: f.source,
        sizeBytes: f.original.size,
        currency: f.status.currency,
        hydration: "queued",
        residentBytes: resident(f.status)
          ? f.original.size
          : f.status.downloading
            ? null
            : 0,
        copyState: directory ? "pending" : "disabled",
        copiedBytes: 0,
        copyPath: null,
        error: null,
      }));
      const budget = async (from: number, includeCurrentDownload: boolean) => {
        let download = 0,
          local = 0;
        for (let i = from; i < files.length; i++) {
          if (
            (i !== from || includeCurrentDownload) &&
            !resident(files[i].status)
          )
            download += files[i].original.size;
          if (directory && !reusable.has(files[i].source))
            local += files[i].original.size;
        }
        job.disk = await diskBudget(
          this.options.provider,
          root,
          plan?.parent ?? null,
          download,
          local,
        );
      };
      await budget(0, true);
      controller.signal.throwIfAborted();
      if (directory && !copy) {
        this.writing = true;
        try {
          copy = await this.copies.create(directory, key);
        } finally {
          this.writing = false;
        }
      }
      if (copy) job.copy = { copyId: copy.copyId, directory: copy.directory };
      job.state = "running";
      active.done = this.run(
        job,
        files,
        copy,
        controller.signal,
        budget,
      ).finally(() => this.finish(job));
    })();
    try {
      await active.ready;
    } catch (e) {
      job.error = issue(e);
      this.backoff(e);
      job.state = controller.signal.aborted ? "cancelled" : "failed";
      this.jobs.delete(job.jobId);
      this.finish(job);
      throw e;
    }
    return this.result(job, false);
  }
  private assertIdle() {
    if (this.closing || this.active || this.writing)
      fail(
        "DOWNLOAD_BUSY",
        this.active
          ? "activeJobId: " + this.active.job.jobId
          : "local storage busy",
      );
  }
  private backoff(e: unknown) {
    if (issue(e).code === "NATIVE_TIMEOUT")
      this.nativeRetryAt = Date.now() + 30_000;
  }
  private finish(job: Job) {
    job.finishedAt = job.updatedAt = now();
    this.active = undefined;
    while (this.jobs.size > 64)
      this.jobs.delete(this.jobs.keys().next().value!);
  }
  private async run(
    job: Job,
    files: SelectedFile[],
    copy: Copy | undefined,
    signal: AbortSignal,
    budget: (from: number, includeCurrentDownload: boolean) => Promise<void>,
  ) {
    let successes = 0;
    try {
      for (const [i, file] of files.entries()) {
        signal.throwIfAborted();
        const row = job.files[i];
        try {
          const source = await this.hydrate(
            file,
            row,
            signal,
            () => budget(i, true),
            () => {
              job.updatedAt = now();
            },
          );
          if (copy) {
            this.writing = true;
            let reused: boolean;
            try {
              reused = await this.copies.reuse(
                copy,
                file,
                source,
                row.hydration === "downloaded",
              );
            } finally {
              this.writing = false;
            }
            if (reused) {
              row.copyState = "reused";
              row.copiedBytes = row.sizeBytes;
            } else {
              await budget(i, false);
              const current = await this.options.provider.inspect(file.source);
              if (
                !resident(current) ||
                current.directory ||
                !current.ubiquitous ||
                current.downloadError
              )
                fail("SOURCE_CHANGED", file.source);
              signal.throwIfAborted();
              this.writing = true;
              try {
                row.copyState = "copying";
                await this.copies.copy(copy, file, source, signal, (bytes) => {
                  row.copiedBytes = bytes;
                  job.updatedAt = now();
                });
                row.copyState = "copied";
              } finally {
                this.writing = false;
              }
            }
            row.copyPath = path.join(copy.directory, file.relative);
          }
          successes++;
        } catch (e) {
          this.backoff(e);
          signal.throwIfAborted();
          row.error = issue(e);
          this.failRow(row, false);
          if (
            ["INSUFFICIENT_SPACE", "ENOSPC", "NATIVE_TIMEOUT"].includes(
              row.error.code,
            )
          )
            throw e;
        }
        job.updatedAt = now();
      }
      signal.throwIfAborted();
      job.state =
        successes === files.length
          ? "succeeded"
          : successes
            ? "partial"
            : "failed";
      job.error = job.files.find((f) => f.error)?.error ?? null;
    } catch (e) {
      job.error = signal.aborted
        ? {
            code: "CANCELLED",
            message: "Download job stopped",
            retryable: true,
          }
        : issue(e);
      job.state = signal.aborted
        ? "cancelled"
        : successes
          ? "partial"
          : "failed";
      for (const row of job.files) {
        if (this.failRow(row, signal.aborted)) row.error ??= job.error;
      }
    }
  }
  private failRow(row: Item, cancelled: boolean) {
    let changed = false;
    if (["queued", "requested", "downloading"].includes(row.hydration)) {
      row.hydration = cancelled ? "cancelled" : "failed";
      changed = true;
    }
    if (["copying", "pending"].includes(row.copyState)) {
      row.copyState = cancelled ? "cancelled" : "failed";
      changed = true;
    }
    return changed;
  }
  private async hydrate(
    file: SelectedFile,
    row: Item,
    signal: AbortSignal,
    budget: () => Promise<void>,
    touch: () => void,
  ) {
    const { provider, pollMs = 2000, timeoutMs = 3_600_000 } = this.options;
    const deadline = Date.now() + timeoutMs;
    let requested = false;
    let mismatchSince: number | undefined;
    let needed = !resident(file.status);
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const parent = await checked(path.dirname(file.source));
      const before = await checked(file.source);
      if (
        !sameId(parent, file.parent) ||
        before.directory ||
        before.size !== file.original.size
      )
        fail("SOURCE_CHANGED", file.source);
      const status = await provider.inspect(file.source);
      if (!status.ubiquitous || status.directory)
        fail("SOURCE_CHANGED", file.source);
      if (status.downloadError) fail("PROVIDER_ERROR", status.downloadError);
      row.currency = status.currency;
      if (resident(status)) {
        const local = await checked(file.source);
        if (
          local.directory ||
          local.size !== file.original.size ||
          !sameId(file.parent, await checked(path.dirname(file.source)))
        )
          fail("SOURCE_CHANGED", file.source);
        if (needed) {
          // First resident sample may straddle File Provider's atomic replacement.
          const confirmed = await provider.inspect(file.source);
          if (confirmed.directory || !confirmed.ubiquitous)
            fail("SOURCE_CHANGED", file.source);
          if (confirmed.downloadError)
            fail("PROVIDER_ERROR", confirmed.downloadError);
          if (!resident(confirmed)) {
            await delay(pollMs, undefined, { signal });
            continue;
          }
          if (
            !sameFile(local, await checked(file.source)) ||
            !sameId(file.parent, await checked(path.dirname(file.source)))
          )
            fail("SOURCE_CHANGED", file.source);
          row.currency = confirmed.currency;
        } else if (!sameFile(local, before) || !sameFile(file.original, local))
          fail("SOURCE_CHANGED", file.source);
        row.hydration = needed ? "downloaded" : "alreadyLocal";
        row.residentBytes = row.sizeBytes;
        return local;
      }
      needed = true;
      file.status = status; // budget includes a file evicted after preflight
      if (
        !status.dataless &&
        !status.downloading &&
        status.currency === "remote"
      ) {
        mismatchSince ??= Date.now();
        if (
          Date.now() - mismatchSince >=
          (this.options.metadataGraceMs ?? 60_000)
        )
          fail("STATE_UNKNOWN", file.source);
      } else mismatchSince = undefined;
      if (status.dataless && !requested && !status.downloading) {
        if (!sameId(before, file.original)) fail("SOURCE_CHANGED", file.source);
        await budget();
        signal.throwIfAborted();
        await provider.request(file.source, {
          dev: before.dev,
          ino: before.ino,
          size: String(before.size),
          parentDev: parent.dev,
          parentIno: parent.ino,
        });
        requested = true;
        row.hydration = "requested";
      } else row.hydration = "downloading";
      row.residentBytes = null;
      touch();
      await delay(pollMs, undefined, { signal });
    }
    fail("DOWNLOAD_TIMEOUT", file.source);
  }
  get({
    jobId,
    offset = 0,
    limit = 50,
  }: {
    jobId: string;
    offset?: number;
    limit?: number;
  }) {
    const job = this.jobs.get(jobId);
    if (!job) fail("JOB_NOT_FOUND", jobId);
    return this.snapshot(job, offset, limit);
  }
  private snapshot(job: Job, offset = 0, limit = 50) {
    const files = job.files;
    const totals = {
      files: files.length,
      alreadyLocal: 0,
      downloaded: 0,
      copied: 0,
      failed: 0,
      logicalBytes: 0,
    };
    for (const f of files) {
      if (f.hydration === "alreadyLocal") totals.alreadyLocal++;
      if (f.hydration === "downloaded") totals.downloaded++;
      if (f.copyState === "copied" || f.copyState === "reused") totals.copied++;
      if (f.error && f.error.code !== "CANCELLED") totals.failed++;
      totals.logicalBytes += f.sizeBytes;
    }
    return structuredClone({
      ...summary(job),
      disk: job.disk,
      totals,
      files: files.slice(offset, offset + limit),
      nextOffset: offset + limit < files.length ? offset + limit : null,
    });
  }
  async cancel(jobId: string) {
    const active = this.active;
    if (active?.job.jobId === jobId) {
      active.controller.abort();
      await active.ready.catch(() => {});
      await active.done;
      return this.snapshot(active.job);
    }
    return this.get({ jobId });
  }
  async cleanup(copyId: string) {
    this.assertIdle();
    this.writing = true;
    try {
      this.cleaning = this.copies.cleanup(copyId);
      return await this.cleaning;
    } finally {
      this.writing = false;
      this.cleaning = undefined;
    }
  }
  async dispose() {
    this.closing = true;
    const active = this.active;
    if (active) {
      active.controller.abort();
      await active.ready.catch(() => {});
      await active.done;
    }
    await this.cleaning?.catch(() => {});
  }
}
