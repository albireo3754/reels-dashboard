# Photos

Find Photos material by date or text, index a capture date, review groups and import copies onto a content card. Photos originals are never moved or deleted.

Tools: `reels tools --group photos`. `photos-status`, `photos-search`, `photos-search-page`, `photos-groups`, `photos-group`, `photos-inspect` and `photos-catalog` only read. `photos-find`, `photos-index`, `photos-catalog-select`, `photos-catalog-verify` and the two imports write app state (an index run, a saved choice, a copy), never the Photos library.

## Find

- Without a date: `reels photos-search`, then `photos-search-page --search-id <id> --offset <nextOffset>` for more.
- On one capture date: `reels photos-index --date <YYYY-MM-DD>` builds the index, `photos-groups` lists its groups, `photos-group` shows one group's assets, `photos-inspect` returns one bounded evidence page (page numbers start at 1).
- `photos-catalog` is the saved list of indexed dates, groups and included/excluded choices; `photos-catalog-select` records a review decision; `photos-catalog-verify` compares a saved date with what Photos holds now. Verify before a plan relies on a saved list.

## Import

To bring a visit's material to the dashboard, use `reels import-photos-bundle --project-id <card> --group-id <id> --index-run-id <run>` (optional `--asset-ids '["<id>",...]'` as JSON). It copies every photo and video of the group, Live Photo motion included, into app storage and attaches them to that one card. Videos become linked edit projects without cards of their own. Rerunning is safe: earlier copies are reused. `reels import-photos-video` imports a single video as its own edit card. Both leave the Photos item unchanged.

There is no move or delete command. Deleting originals is a desktop-only choice the user makes explicitly; "organize" or "정리" never means delete. People are never shown publicly: crop or mosaic instead of asking.
