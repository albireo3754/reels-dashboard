import { z } from "zod";

/** Input fields of a list that can be read in parts. A caller that sends neither gets the whole list. */
export const pageFields = {
  limit: z.number().int().min(1).max(500).optional().describe("At most this many entries."),
  offset: z.number().int().min(0).optional().describe("Entries to skip; nextOffset of the part before."),
};
type PageInput = { limit?: number; offset?: number };

export const wantsPage = ({ limit, offset }: PageInput) => limit !== undefined || offset !== undefined;

export function pageOf<T>(entries: readonly T[], { limit, offset = 0 }: PageInput) {
  const end = limit === undefined ? entries.length : offset + limit;
  return {
    items: entries.slice(offset, end),
    total: entries.length,
    nextOffset: end < entries.length ? end : null,
  };
}
