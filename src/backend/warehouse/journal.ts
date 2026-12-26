import fs, { constants } from "node:fs";
import { hash } from "./identity";
import { noLinks, sourcesPath } from "./paths";
import { jsonl } from "./readers/files";
import { fail, hashable } from "./types";

export type JournalReadResult<TEntry> = {
  entries: TEntry[];
  bytes: number;
  hash: string;
  pending: number;
};

export function readAppendJournal<
  TEntry extends { event_id: string; hash: string },
>(options: {
  file: string;
  conflictMessage: string;
  validate: (raw: unknown) => string;
}): JournalReadResult<TEntry> {
  if (!fs.existsSync(options.file))
    return {
      entries: [] as TEntry[],
      bytes: 0,
      hash: hash(""),
      pending: 0,
    };
  noLinks(options.file);
  const log = jsonl(options.file),
    seen = new Map<string, string>(),
    entries: TEntry[] = [];
  for (const raw of log.data) {
    const digest = options.validate(raw);
    const entry = raw as TEntry;
    if (seen.has(entry.event_id) && seen.get(entry.event_id) !== digest)
      fail("EVENT_CONFLICT", options.conflictMessage, "mismatch");
    if (!seen.has(entry.event_id)) entries.push(entry);
    seen.set(entry.event_id, digest);
  }
  return { entries, bytes: log.bytes, hash: log.hash, pending: log.pending };
}

export function appendJournalEvent<
  TEntry extends { event_id: string; hash: string },
>(options: {
  db: string;
  file: string;
  eventId: string;
  digest: string;
  tailMessage: string;
  read: () => JournalReadResult<TEntry>;
  buildEvent: () => TEntry;
}): { event: TEntry; duplicate: boolean } {
  const journal = options.read();
  if (journal.pending) fail("JOURNAL_CORRUPT", options.tailMessage, "local_io");
  const prior = journal.entries.find((e) => e.event_id === options.eventId);
  if (prior) {
    if (prior.hash !== options.digest)
      fail("EVENT_CONFLICT", "Event ID already has a different payload.", "mismatch");
    return { event: prior, duplicate: true };
  }
  const dir = sourcesPath(options.db);
  noLinks(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  noLinks(options.file);
  const event = options.buildEvent();
  const fd = fs.openSync(
    options.file,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_APPEND |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, hashable(event) + "\n");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const d = fs.openSync(dir, "r");
  try {
    fs.fsyncSync(d);
  } finally {
    fs.closeSync(d);
  }
  return { event, duplicate: false };
}
