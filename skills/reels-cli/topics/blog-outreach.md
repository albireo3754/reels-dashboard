# Blog neighbor outreach

The outreach records (collected chat messages, scored posts, picks and their outcomes), the scheduled outreach run and the weekly neighbor-list sync, in one private SQLite file. Works without the app.

`reels blog-outreach <command>` keeps its records in `<profile>/blog-outreach/outreach.sqlite` (`--db` or `REELS_OUTREACH_DB` for another file) and runs with `bun` (`REELS_BUN`, then `PATH`, then `~/.bun/bin/bun`; `BUN_NOT_FOUND` exits 11). `reels blog-outreach --help` lists the commands and `reels blog-outreach <command> --help` every option of one.

## Output is not a reels document

stdout is the records' own output, not `{"ok":…,"tool":…}`:

- Record commands (`init`, `ingest`, `candidates`, `score`, `select`, `result`, `neighbor`) print one line `{"ok": true, "data": …}`; a rejection is `"ok": false` with exit 1.
- `export <dataset>` prints JSON lines of one view.
- `start` and `vote` print run.py's plain report line (exit 1 after a stop or a failure); `neighbor-sync` prints one JSON line.
- An argument error exits 2 with the usage on stderr and nothing on stdout. Read stderr; do not retry the same arguments.

## Records

`select --post-url <url>` picks a post, issues an `action_id` and excludes its blog until `result --action-id <id> --result failed|skipped`. Record `partial` whenever anything reached Naver. `neighbor --blog-id <id> --status <s>` corrects a confirmed neighbor relation. The record commands never contact Naver or KakaoTalk.

## The scheduled run

```sh
reels blog-outreach start 2026-11-30T09:30:00+09:00   # or --at / --scheduled-at <time>
reels blog-outreach start manual                      # now, to the minute
reels blog-outreach start dry-run                     # touches nothing
reels blog-outreach vote <token> <grades...>
```

`start` takes the slot once: as the argument, `--at` or `--scheduled-at`. When to run (interval, minutes, jitter, the hours and daily share after 3000 mutual neighbors) is the trigger's decision; `start` runs the slot it is given at once, any minute. A value that is not an ISO time with a timezone, a future time, or one more than 2 hours old (a ballot's lifetime) is skipped without touching anything. `--no-jitter` is accepted and ignored. What stays in the CLI: the 100 pending-request cap and one pick per slot. It reads the KakaoTalk room, fetches public posts and prints a ballot or hands one post to Aside; `vote` grades a ballot and hands the best post to Aside. The room, blog id and Aside account come from `workflow-config.json` next to the database.

## Neighbor sync

`reels blog-outreach neighbor-sync [--dry-run] [--from-file <saved Aside output>] [--only <ids>] [--lock-wait-min <n>]` is the weekly full read of the neighbor lists. Only a complete read lowers a status. It waits up to `--lock-wait-min` minutes (default 20, 0 gives up at once) for the Aside profile lock.

See `pipelines/blog-outreach-bun/README.md` in the repository for the full contract.
