# Unified store

The unified store `<profile>/reels.sqlite`: migrate dashboard.json, workflow run records, input forms and blog results into it, verify it, and link workflow runs to cards. Works without the app, and refuses while the app runs.

- `reels store status`: counts, unlinked runs and each card's derived run progress. Reads only.
- `reels store migrate --dry-run`: reports what a migration would do and writes nothing.
- `reels store migrate --apply`: backs the sources up to `<profile>/store-backups/<time>/` and creates the store. A rerun with the same sources is `unchanged`; a store that already differs is `STORE_DIVERGED` (exit 5).
- `reels store migrate --verify`: compares the store with the sources (`STORE_MISMATCH`, exit 5).
- `--link <runId>=<projectId>` (repeatable), `--accept-missing-run <runId>` (repeatable; leaves out a run whose checkpoint cannot be read) and `--workflow-data <dir>` adjust a migration; `reels store link-run <runId> <projectId>` links one run afterwards (an unlinked run needs `--target`).
- `reels store relabel-run <runId> <target>` corrects what a run made. `.data.previousKept` names what still keeps the card in the old target.

`link-run` answers `RUN_NOT_FOUND` or `PROJECT_NOT_FOUND` with the read that lists the ids. `STORE_MISSING` means the profile has no store yet; its `next` is the dry run, and whether to apply is the user's decision.

Every migrate mode refuses while the app runs (`APP_RUNNING`, exit 6): the user must quit it first. Migrating changes where the app keeps its data, so run `--apply` only when the user asked for the migration; `--dry-run` and `status` are always safe. See `docs/unified-store.md` in the repository.
