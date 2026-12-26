import { hash, referenceIdentity } from "./identity";
import { appendJournalEvent, readAppendJournal } from "./journal";
import { journalPath } from "./paths";
import { parseReference } from "./readers/references";
import { fail } from "./types";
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
  return readAppendJournal<JournalEntry>({
    file: journalPath(db),
    conflictMessage: "Journal event ID conflicts.",
    validate: (raw) => {
      const entry = raw as Record<string, unknown>;
      const payload = parseReference(entry.payload),
        digest = hash(payload);
      if (
        entry.schema_version !== 1 ||
        digest !== entry.hash ||
        entry.event_id !== payload.event_id ||
        entry.ref_id !==
          referenceIdentity(
            payload.reference.source_url,
            payload.reference.platform,
          ).refId
      )
        fail("JOURNAL_CORRUPT", "Reference journal checksum is invalid.", "local_io");
      return digest;
    },
  });
}
export function appendReference(
  db: string,
  input: ReferenceInput,
  refId: string,
) {
  const payload = { ...input, event_id: input.event_id ?? hash(input) },
    digest = hash(payload);
  return appendJournalEvent<JournalEntry>({
    db,
    file: journalPath(db),
    eventId: payload.event_id,
    digest,
    tailMessage:
      "Unknown incomplete journal tail; preserve it and inspect before writing.",
    read: () => readJournal(db),
    buildEvent: () => ({
      schema_version: 1,
      event_id: payload.event_id,
      ref_id: refId,
      payload,
      hash: digest,
      received_at: new Date().toISOString(),
    }),
  });
}
