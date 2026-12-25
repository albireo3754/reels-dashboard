import { stat, statfs } from "node:fs/promises";
import path from "node:path";
import {
  closeCutOffReports,
  PHOTOS_SYNC_RESERVE_BYTES,
  syncPhotos,
  type BundleAsset,
  type MaterializedMedia,
  type PhotosDayScan,
  type PhotosImportEntry,
  type PhotosImportLedger,
} from "../features/reel-editing";
import { dayIn, type Schedule } from "../features/scheduler";
import type { Dashboard } from "../shared/contracts";
import { isMissing, readJsonFile, writeJsonAtomic } from "../shared/lib/fs";
import { editOwner } from "../shared/production-project";
import {
  emptyPhotosSyncState,
  getPhotosSyncInput,
  photosSyncStateSchema,
  photosSyncSummary,
  type PhotosSyncReport,
  type PhotosSyncState,
  type PhotosSyncStatus,
  type PhotosSyncView,
} from "../shared/photos-sync";
import type { ActionHandle, ActionOutcome, ActionRunner } from "./scheduler";
import type { RunRow } from "./scheduler-store";

export interface PhotosSyncOptions {
  root: string;
  /** Null when this app instance must not read Photos (background QA on a real library). */
  photos: {
    permission(): Promise<string>;
    scan(date: string): Promise<PhotosDayScan>;
    materialize(input: { date: string; assetId: string; reserveBytes: number }): Promise<MaterializedMedia>;
  } | null;
  editor: {
    photosLedger(): Promise<PhotosImportLedger>;
    copyPhotosAsset(asset: BundleAsset, copy: () => Promise<MaterializedMedia>): Promise<{ status: "copied" | "known"; entry: PhotosImportEntry }>;
  };
  excluded(): Promise<Set<string>>;
  dashboard(): Promise<Dashboard>;
  changed?(): void;
  now?: () => Date;
  freeBytes?: () => Promise<number>;
}

/** Cards that use a copy: as a resource, or through the video's edit project. */
export function cardLookup(dashboard: Dashboard) {
  const byPath = new Map<string, { id: string; title: string }[]>();
  for (const { id, title, resources } of dashboard.projects)
    for (const resource of resources ?? []) byPath.set(resource.path, [...(byPath.get(resource.path) ?? []), { id, title }]);
  return (entry: PhotosImportEntry) => {
    const owner = entry.editId ? editOwner(dashboard, { kind: "video", id: entry.editId }) : undefined;
    return [...(byPath.get(entry.sourcePath) ?? []), ...(owner ? [{ id: owner.id, title: owner.title }] : [])];
  };
}

/** Runs the daily Photos sync and keeps its reports in `<userData>/photos-sync.json`. */
export class PhotosSync {
  private active?: { runId: string; done: Promise<PhotosSyncReport> };
  private now: () => Date;
  constructor(private options: PhotosSyncOptions) {
    this.now = options.now ?? (() => new Date());
  }
  get file() {
    return path.join(this.options.root, "photos-sync.json");
  }
  private load(): Promise<PhotosSyncState> {
    return readJsonFile(this.file, (value) => photosSyncStateSchema.parse(value), emptyPhotosSyncState);
  }

  async view(input: unknown = {}): Promise<PhotosSyncView> {
    const { limit } = getPhotosSyncInput.parse(input ?? {});
    const { scannedThrough, retryDates, reports } = closeCutOffReports(await this.load(), this.active?.runId);
    return { ...(scannedThrough ? { scannedThrough } : {}), retryDates, reports: reports.slice(0, limit) };
  }

  async run(input: { runId: string; trigger: string; since?: string; signal: AbortSignal }): Promise<PhotosSyncReport> {
    // A stopped run may still be finishing its last file.
    while (this.active) await this.active.done.catch(() => {});
    const done = this.sync(input);
    this.active = { runId: input.runId, done };
    try {
      return await done;
    } finally {
      this.active = undefined;
      this.options.changed?.();
    }
  }

  private async sync({ signal, ...input }: { runId: string; trigger: string; since?: string; signal: AbortSignal }) {
    const { photos, editor } = this.options;
    if (!photos) throw new Error("photos-unavailable: this app instance does not read Photos");
    const root = this.options.root;
    return syncPhotos(input, {
      permission: photos.permission,
      scan: photos.scan,
      excluded: this.options.excluded,
      ledger: () => editor.photosLedger(),
      exists: async (file) => {
        try {
          return (await stat(file)).isFile();
        } catch (error) {
          if (isMissing(error)) return false;
          throw error;
        }
      },
      freeBytes:
        this.options.freeBytes ??
        (async () => {
          const disk = await statfs(root);
          return disk.bavail * disk.bsize;
        }),
      copy: (asset, date) =>
        editor.copyPhotosAsset(asset, () =>
          photos.materialize({ date, assetId: asset.id, reserveBytes: PHOTOS_SYNC_RESERVE_BYTES }),
        ),
      bytes: async (entry) => {
        const files = [entry.sourcePath, ...(entry.pairedVideoPath ? [entry.pairedVideoPath] : [])];
        return (await Promise.all(files.map(async (file) => (await stat(file)).size))).reduce((a, b) => a + b, 0);
      },
      cards: async () => cardLookup(await this.options.dashboard()),
      load: () => this.load(),
      save: async (state) => {
        await writeJsonAtomic(this.file, state, { mode: 0o600 });
        this.options.changed?.();
      },
      today: () => dayIn(this.now(), "Asia/Seoul"),
      now: this.now,
      signal,
    });
  }
}

const outcomes: Record<PhotosSyncStatus, ActionOutcome["status"]> = {
  running: "failed",
  copied: "ok",
  "nothing-new": "ok",
  "disk-limit": "partial",
  partial: "partial",
  "permission-required": "blocked",
  interrupted: "interrupted",
  failed: "failed",
};
export function photosSyncOutcome(report: PhotosSyncReport): ActionOutcome {
  const status = outcomes[report.status];
  const summary = photosSyncSummary(report);
  return {
    status,
    ...(status === "ok" ? {} : { reason: report.reason ?? report.status }),
    summary,
    result: { runId: report.runId, status: report.status, summary },
  };
}

/** The scheduler's photos-sync action. It has no process of its own: stopping sets a flag. */
export class PhotosSyncRunner implements ActionRunner {
  constructor(
    private sync: PhotosSync,
    private stopGraceMs = 5000,
  ) {}

  async start({ schedule, run }: { schedule: Schedule; run: RunRow }): Promise<ActionHandle> {
    if (schedule.action.kind !== "photos-sync") throw new Error("photos-sync runner got another action");
    const abort = new AbortController();
    let giveUp: (outcome: ActionOutcome) => void = () => {};
    const gaveUp = new Promise<ActionOutcome>((resolve) => (giveUp = resolve));
    const finished = this.sync
      .run({ runId: run.run_id, trigger: run.trigger, since: schedule.action.since, signal: abort.signal })
      .then(photosSyncOutcome);
    finished.catch(() => {});
    return {
      done: Promise.race([finished, gaveUp]),
      // The file being written may take minutes. It is recorded when it ends, or found
      // finished by the next run; the scheduler does not wait for it past the grace time.
      stop: async () => {
        abort.abort();
        const timer = setTimeout(() => giveUp({ status: "interrupted", reason: "stopped" }), this.stopGraceMs);
        await Promise.race([finished.catch(() => {}), gaveUp]);
        clearTimeout(timer);
      },
    };
  }
  async stopSession() {}
  async stopOrphan() {}
}
