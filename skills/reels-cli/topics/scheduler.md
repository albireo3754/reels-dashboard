# Built-in schedules

The app's own schedules: list them, change one, start a manual run and read run history.

An `aside` run instructs Aside once and judges the result against the app's records; a `photos-sync` run copies recent Photos into app storage (`reels get-photos-sync` for its report).

Tools: `reels tools --group scheduler`. Needs the app.

- `reels get-schedules`: every schedule with `nextRunAt`, the last run and active runs.
- `reels get-schedule-runs [--id <id>] [--status <s>] [--limit <n>]`: runs, newest first, with status (`ok`, `partial`, `failed`, `blocked`, `missed`, `skipped`, `interrupted`) and a reason code.
- `reels set-schedule --id <id> ...`: create or change one. Pause with `reels set-schedule --input '{"id":"<id>","enabled":false}'` (a flag can only say true); resume with `--enabled`. There is no delete. A schedule an account block paused stays off until the user fixes the cause.
- `reels run-schedule-now --id <id>`: queue one manual run. There is no daily limit (every call queues a run; one requested while the schedule runs ends `skipped/already-running`), and it may act on a signed-in browser profile through Aside, so run it only when the user asked for that schedule. If the schedule's `pausedReason` starts with `blocked:` (captcha, restricted, ...), do not run it manually until the cause is fixed.

A run is never retried automatically, and exit 0 from Aside is not success: read the run's status. Never repeat an uncertain start; read `get-schedule-runs` instead. See `docs/scheduler.md` in the repository.
