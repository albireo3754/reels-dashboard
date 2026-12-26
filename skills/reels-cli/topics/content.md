# Content cards and publication records

Content cards on the dashboard: read and register entries, record where each is posted, topic pitches, source boards, merges, weekly goals and the progress report.

Tools: `reels tools --group content` and `reels tools --group planning`. Card ids are `.data.dashboard.projects[].id` of `reels list-projects --view summary` (not the editing-project uuids). Every write here takes the dashboard revision: `.data.updatedAt` of `get-content`, or `.data.dashboard.updatedAt` of `list-projects`.

## Read

- `reels get-content --project-id <card>`: one card, its resources and the current dashboard revision as `.data.updatedAt`.
- `reels list-projects --view summary`: the cards under `.data.dashboard.projects`, unfinished ones first, plus `.data.dashboard.updatedAt`. Each has its `state` (`review`, `channel_pending`, `in_progress`, `scheduled`, `complete`), which already weighs stage and channels, and where they say something `priority`, `needsUserReview`, `channels`, `scheduledPast` and the open run's `progress`. One page has 100; `--offset <nextOffset>` reads on. Editing projects are a separate list, `.data.editorProjects`.
- `reels list-projects --view summary --query <text>`: whether a card exists already. Ask this before making a card; do not conclude it from one page of the list.
- `reels list-projects --view full`: every stored field of every card and all cached Reels. Send it to a file or `jq`. For one card use `get-content`.
- `reels get-weekly-goals`: this and next week's posting goal per channel (published, booked, remaining, candidates in work order).
- `reels get-topic-board`: pitches for what to make next. `reels get-source-board --project-id <card>`: one card's ranked sources.

## Record where a card is posted

`set-publication` changes one channel of one card and leaves everything else alone, so it is the write to use for publication state; no full `upsert-content` is needed.

```sh
reels get-content --project-id <card>                       # .data.updatedAt
reels set-publication --project-id <card> --expected-updated-at <rev> --channel blog --status published --url <live url> --published-at <YYYY-MM-DD>
```

Check `reels tools set-publication` for the exact flags. Channels are `instagram`, `naver-clip`, `blog` and `youtube` (with `--format shorts|long`). States are `planned`, `draft` (saved on the channel, not public), `scheduled` (with `scheduledAt` and its offset), `published` and `none`. Record `published` only after you saw the live post; a saved draft is `draft`. Register the channels still to come as `planned` first, otherwise one live channel completes the card.

## Register or change a card

`upsert-content` replaces the card's content fields and its resources as a whole: read the card with `get-content`, change what you need, send the whole object back. A new idea gets its own card (`stage: idea`) before it gets pitches. `priority` is the user's working order; it never marks work done. `list-local-media --directory <path>` lists the media files of one folder, for the paths of new resources.

`merge-projects` joins explicit source cards into a target and keeps a backup. `link-project-edit` attaches an existing saved edit to a card. `scan-orphan-edits` finds cards the editor created on its own, and `list-project-edits` lists every saved edit with the cards that own it. Merge only cards the user named.

## Pitches and source boards

`set-pitches` replaces a card's pitches (max 8, an empty list removes them); `decide-pitch` records the user's choice (`picked`, `dropped`, `proposed` to undo). Record a decision only when the user made it. `set-source-board` replaces a card's ranked sources with the revision from `get-source-board`; `--board null` removes them. Boards are mirrored to the owner's phone: no local paths or credentials in them.

## Progress report

`reels report` writes the current progress (today's pick, counts by state, weekly goals, the work order, what waits for review, recent posts) to one HTML file and prints its path as `data.path`. Use it to show the user where things stand or to hand another agent the same picture; the report is also embedded as JSON in `<script id="reels-status-report">`. It changes nothing in the app, works without it and replaces only its own file.

## Planning snapshot

`reels get-planning` reads the imported calendar/Linear snapshot and its revision; `reels sync-planning` imports confirmed events or issues with that revision.
