import fs from "node:fs";
import { constants } from "node:fs";
import { hash, referenceIdentity } from "./identity";
import { journalPath, sourcesPath, noLinks } from "./paths";
import { jsonl } from "./readers/files";
import { parseReference } from "./readers/references";
import { fail, hashable } from "./types";
import type { ReferenceInput } from "./schema";
export type JournalEntry = {
  schema_version: 1;
  event_id: string;
  ref_id: string;
  payload: ReferenceInput;
  hash: string;
  received_at: string;
};
export function readJournal(db: string) {
  const file = journalPath(db);
  if (!fs.existsSync(file))
    return {
      entries: [] as JournalEntry[],
      bytes: 0,
      hash: hash(""),
      pending: 0,
    };
  noLinks(file);
  const log = jsonl(file),
    seen = new Map<string, string>(),
    entries: JournalEntry[] = [];
  for (const raw of log.data) {
    const payload = parseReference(raw.payload),
      digest = hash(payload);
    if (
      raw.schema_version !== 1 ||
      digest !== raw.hash ||
      raw.event_id !== payload.event_id ||
      raw.ref_id !==
        referenceIdentity(
          payload.reference.source_url,
          payload.reference.platform,
        ).refId
    )
      fail("JOURNAL_CORRUPT", "Reference journal checksum is invalid.", 11);
    if (seen.has(raw.event_id) && seen.get(raw.event_id) !== digest)
      fail("EVENT_CONFLICT", "Journal event ID conflicts.", 5);
    if (!seen.has(raw.event_id)) entries.push(raw as JournalEntry);
    seen.set(raw.event_id, digest);
  }
  return { entries, bytes: log.bytes, hash: log.hash, pending: log.pending };
}
export function appendReference(
  db: string,
  input: ReferenceInput,
  refId: string,
) {
  const payload = { ...input, event_id: input.event_id ?? hash(input) },
    digest = hash(payload),
    journal = readJournal(db);
  if (journal.pending)
    fail(
      "JOURNAL_CORRUPT",
      "Unknown incomplete journal tail; preserve it and inspect before writing.",
      11,
    );
  const prior = journal.entries.find((e) => e.event_id === payload.event_id);
  if (prior) {
    if (prior.hash !== digest)
      fail("EVENT_CONFLICT", "Event ID already has a different payload.", 5);
    return { event: prior, duplicate: true };
  }
  const dir = sourcesPath(db),
    file = journalPath(db);
  noLinks(dir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  noLinks(file);
  const event: JournalEntry = {
    schema_version: 1,
    event_id: payload.event_id,
    ref_id: refId,
    payload,
    hash: digest,
    received_at: new Date().toISOString(),
  };
  const fd = fs.openSync(
    file,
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
