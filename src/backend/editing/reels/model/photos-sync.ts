import { errorMessage } from "../../../../shared/lib/errors";
import {
  maxPhotosSyncReports,
  type PhotosSyncReport,
  type PhotosSyncState,
  type PhotosSyncStatus,
  type PhotosSyncVisit,
} from "../../../../domain/photos/photos-sync";
import type { BundleMediaKind, PhotosImportEntry, PhotosImportLedger } from "./photos-bundle";

/** Copies stop before free space would drop below this. */
export const PHOTOS_SYNC_RESERVE_BYTES = 20_000_000_000;
export const PHOTOS_SYNC_WINDOW_DAYS = 14;
const MAX_LISTED_FAILURES = 50;

export interface PhotosScanAsset {
  id: string;
  capturedAt?: string;
  mediaKind: BundleMediaKind;
  publicFilename?: string;
  isScreenshot: boolean;
  /** Photos' own size estimate; absent when unknown. */
  expectedBytes?: number;
}
export interface PhotosDayScan {
  date: string;
  assets: PhotosScanAsset[];
  groups: { start?: string; end?: string; assetIDs: string[] }[];
}
export interface PhotosSyncDeps {
  /** Reads the current authorization; never asks for it. */
  permission(): Promise<string>;
  scan(date: string): Promise<PhotosDayScan>;
  /** Assets the user excluded. Throws when the saved list cannot be trusted. */
  excluded(): Promise<Set<string>>;
  ledger(): Promise<PhotosImportLedger>;
  /** False only when the file is known to be gone; other read errors throw. */
  exists(file: string): Promise<boolean>;
  /**
   * Copies and records one asset; "known" when someone else recorded another copy first.
   * `admit` runs last before the file is made and throws when it must not be.
   */
  copy(asset: PhotosScanAsset, date: string, admit: () => Promise<void>): Promise<{ status: "copied" | "known"; entry: PhotosImportEntry }>;
  bytes(entry: PhotosImportEntry): Promise<number>;
  /** Looks up the cards that use a copy, from one dashboard read. */
  cards(): Promise<(entry: PhotosImportEntry) => { id: string; title: string }[]>;
  load(): Promise<PhotosSyncState>;
  save(state: PhotosSyncState): Promise<void>;
  /** Today in Asia/Seoul, the calendar Photos days are read in. */
  today(): string;
  now(): Date;
  signal: AbortSignal;
}

export function addDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
/** The last 14 days, every day not read yet, and the days that still owe something. */
export function photosSyncDates(state: Pick<PhotosSyncState, "scannedThrough" | "retryDates">, today: string, since?: string) {
  const window = addDays(today, 1 - PHOTOS_SYNC_WINDOW_DAYS);
  const unread = state.scannedThrough ?? since ?? window;
  const dates = new Set(state.retryDates.filter((date) => date <= today));
  for (let date = unread < window ? unread : window; date <= today; date = addDays(date, 1)) dates.add(date);
  return [...dates].sort();
}

/** The leading code of an app or native error ("disk-reserve: ..."); messages may hold paths. */
export function errorCode(error: unknown) {
  const text = errorMessage(error);
  return /^([a-z][a-z0-9-]{2,40}):/.exec(text)?.[1] ?? "copy-failed";
}

/** Sorted days as unbroken ranges, so a report never claims days it did not read. */
export function dateRanges(dates: string[]) {
  const ranges: { from: string; to: string }[] = [];
  for (const date of dates) {
    const last = ranges.at(-1);
    if (last && addDays(last.to, 1) === date) last.to = date;
    else ranges.push({ from: date, to: date });
  }
  return ranges;
}

/** Puts a report first, replacing the earlier version of the same run. */
export function withReport(state: PhotosSyncState, report: PhotosSyncReport): PhotosSyncState {
  return {
    ...state,
    reports: [report, ...state.reports.filter((r) => r.runId !== report.runId)].slice(0, maxPhotosSyncReports),
  };
}
/** A run that is still "running" in the file but not in the app was cut off. */
export function closeCutOffReports(state: PhotosSyncState, activeRunId?: string): PhotosSyncState {
  return {
    ...state,
    reports: state.reports.map((r) =>
      r.status === "running" && r.runId !== activeRunId ? { ...r, status: "interrupted" as const } : r,
    ),
  };
}

export async function syncPhotos(
  input: { runId: string; trigger: string; since?: string },
  deps: PhotosSyncDeps,
): Promise<PhotosSyncReport> {
  let state = closeCutOffReports(await deps.load());
  let report: PhotosSyncReport = {
    runId: input.runId,
    trigger: input.trigger,
    status: "running",
    startedAt: deps.now().toISOString(),
  };
  const store = async () => {
    state = withReport(state, report);
    await deps.save(state);
  };
  const finish = async (status: PhotosSyncStatus, reason?: string) => {
    report = { ...report, status, ...(reason ? { reason } : {}), finishedAt: deps.now().toISOString() };
    await store();
    return report;
  };
  const today = deps.today();
  const dates = photosSyncDates(state, today, input.since);
  // Every day of this run is owed until it was read with full access and all of it is in.
  state = { ...state, retryDates: dates };
  await store();

  try {
    const permission = await deps.permission();
    report = { ...report, permission };
    if (!["authorized", "limited"].includes(permission)) return await finish("permission-required");
    // Access can change while the days are read; only a day read with full access is settled.
    const readInFull = new Set<string>();
    const accessLost = async () => {
      const current = await deps.permission().catch(() => undefined);
      report = { ...report, permission: current && current !== permission ? current : undefined };
    };
    let excluded: Set<string>;
    try {
      excluded = await deps.excluded();
    } catch {
      return await finish("failed", "catalog-unreadable");
    }

    const scans: PhotosDayScan[] = [];
    const unread: string[] = [];
    let firstScanError = "";
    for (const date of dates) {
      if (deps.signal.aborted) return await finish("interrupted");
      try {
        scans.push(await deps.scan(date));
        const current = await deps.permission().catch(() => "unknown");
        if (permission === "authorized" && current === "authorized") readInFull.add(date);
        else if (current !== "unknown") report = { ...report, permission: current };
        report = { ...report, ranges: dateRanges(scans.map((s) => s.date)) };
      } catch (error) {
        const code = errorCode(error);
        if (code === "photos-permission-required") {
          await accessLost();
          return await finish("permission-required");
        }
        firstScanError ||= code;
        unread.push(date);
        report = { ...report, unreadDates: [...unread] };
      }
    }
    if (!scans.length) return await finish("failed", firstScanError === "copy-failed" ? "scan-failed" : firstScanError);

    const ledger = await deps.ledger();
    const skipped = { known: 0, screenshots: 0, excluded: 0, missingCopy: 0 };
    const failures: NonNullable<PhotosSyncReport["failures"]> = [];
    const queue: { asset: PhotosScanAsset; date: string }[] = [];
    const known = new Map<string, PhotosImportEntry>();
    const outcome = new Map<string, "copied" | "failed" | "remaining">();
    const fail = (asset: PhotosScanAsset, date: string, reason: string) => {
      outcome.set(asset.id, "failed");
      failures.push({ assetId: asset.id, localDate: date, reason });
    };
    for (const scan of scans)
      for (const asset of scan.assets) {
        const entry = ledger.assets[asset.id];
        if (entry) known.set(asset.id, entry);
        if (asset.isScreenshot) skipped.screenshots++;
        else if (excluded.has(asset.id)) skipped.excluded++;
        else if (entry) {
          // A copy that is gone is not brought back here; a card import still restores it.
          try {
            const present = (await deps.exists(entry.sourcePath)) && (!entry.pairedVideoPath || (await deps.exists(entry.pairedVideoPath)));
            if (present) skipped.known++;
            else skipped.missingCopy++;
          } catch {
            fail(asset, scan.date, "copy-unreadable");
          }
        } else {
          queue.push({ asset, date: scan.date });
          outcome.set(asset.id, "remaining");
        }
      }
    queue.sort((a, b) => (a.asset.capturedAt ?? a.date).localeCompare(b.asset.capturedAt ?? b.date));

    const copied = { videos: 0, photos: 0, bytes: 0 };
    const cardsOf = await deps.cards();
    const visits = () => {
      const list: PhotosSyncVisit[] = [];
      for (const scan of scans) {
        const byId = new Map(scan.assets.map((a) => [a.id, a]));
        for (const group of scan.groups) {
          const ids = group.assetIDs.filter((id) => outcome.has(id));
          if (!ids.length) continue;
          const members = group.assetIDs.flatMap((id) => byId.get(id) ?? []).filter((a) => !a.isScreenshot && !excluded.has(a.id));
          const tally = (value: string) => ids.filter((id) => outcome.get(id) === value).length;
          const cards = new Map(group.assetIDs.flatMap((id) => (known.has(id) ? cardsOf(known.get(id)!) : [])).map((c) => [c.id, c]));
          list.push({
            localDate: scan.date,
            ...(group.start ? { start: group.start } : {}),
            ...(group.end ? { end: group.end } : {}),
            videos: members.filter((a) => a.mediaKind === "video").length,
            photos: members.filter((a) => a.mediaKind === "photo").length,
            copied: tally("copied"),
            failed: tally("failed"),
            remaining: tally("remaining"),
            cards: [...cards.values()],
          });
        }
      }
      return list;
    };
    // The dates that still owe something are saved with every report, so a crash loses nothing.
    const progress = async () => {
      const remaining = queue.filter((q) => outcome.get(q.asset.id) === "remaining");
      report = {
        ...report,
        copied: { ...copied },
        skipped: { ...skipped },
        remaining: remaining.length,
        failedCount: failures.length,
        failures: failures.slice(0, MAX_LISTED_FAILURES),
        visits: visits(),
      };
      // Limited access hides assets: those days stay owed until access is full.
      const owed = new Set([...failures.map((f) => f.localDate), ...remaining.map((q) => q.date)]);
      state = { ...state, scannedThrough: today, retryDates: dates.filter((date) => owed.has(date) || !readInFull.has(date)) };
      await store();
    };
    await progress();

    let stop: { status: PhotosSyncStatus; reason?: string } | undefined;
    for (const { asset, date } of queue) {
      if (deps.signal.aborted) {
        stop = { status: "interrupted" };
        break;
      }
      // Asked once the copy is about to start: the user may exclude something, or the run may be
      // stopped, while it waits for a card import to finish.
      const admit = async () => {
        try {
          excluded = await deps.excluded();
        } catch {
          throw new Error("catalog-unreadable: the exclusion list cannot be read");
        }
        if (excluded.has(asset.id)) throw new Error("asset-excluded: excluded while the sync ran");
        if (deps.signal.aborted) throw new Error("sync-stopped: the run was stopped");
      };
      try {
        const result = await deps.copy(asset, date, admit);
        if (result.status === "known") {
          outcome.delete(asset.id);
          skipped.known++;
        } else {
          outcome.set(asset.id, "copied");
          copied[asset.mediaKind === "video" ? "videos" : "photos"]++;
          copied.bytes += await deps.bytes(result.entry).catch(() => 0);
        }
      } catch (error) {
        const code = errorCode(error);
        if (code === "disk-reserve") stop = { status: "disk-limit" };
        else if (code === "sync-stopped") stop = { status: "interrupted" };
        else if (code === "catalog-unreadable") stop = { status: "failed", reason: code };
        else if (code === "photos-permission-required") {
          await accessLost();
          stop = { status: "permission-required" };
        } else if (code === "asset-excluded") {
          outcome.delete(asset.id);
          skipped.excluded++;
        }
        else fail(asset, date, code);
      }
      if (stop) break;
      await progress();
    }
    await progress();
    // Stopped while the last file was written: it counts, but the run was cut short.
    if (!stop && deps.signal.aborted) stop = { status: "interrupted" };
    if (stop) return await finish(stop.status, stop.reason);
    if (failures.length || unread.length) return await finish("partial");
    return await finish(copied.videos + copied.photos ? "copied" : "nothing-new");
  } catch (error) {
    // Reading the ledger, the dashboard or the profile failed: nothing below can be trusted.
    return await finish("failed", errorCode(error) === "copy-failed" ? "sync-error" : errorCode(error));
  }
}
