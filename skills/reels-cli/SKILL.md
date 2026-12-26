---
name: reels-cli
description: Operate Reels Dashboard from a shell with the `reels` CLI - content cards and publication records, video editing and renders, Photos imports, blog records and outreach, insights, local warehouse analysis, schedules and the after-work queue. Read this core guide, then the relevant `reels help agent` topic. Use skills/reels-workflow to author and resume YAML workflows.
---

# Reels CLI

`reels` is how an agent works with Reels Dashboard. Most commands call the running app through the same tools as its MCP server; the app owns projects, Photos access, render jobs and schedules. Several agents and the user share one app and one profile, so the rules below are about not stepping on each other as much as about syntax. If `reels` is not on `PATH`, run `node <repo>/dist-cli/reels.mjs` instead.

## Read the guide for your job

This file is the part every agent needs. Each job has its own short guide, printed by `reels help agent <topic>` (the list with summaries is `data.topics` of `reels help agent`). The name of a tool group works as a topic too: `reels help agent render` prints `editing`. Read the topic before the first call of that kind in a session.

| Job | Topic |
| --- | --- |
| Content cards, publication records, pitches, weekly goals, progress report | `content` |
| Video editing projects, preview frames, renders, slow motion | `editing` |
| Finding and importing Photos material | `photos` |
| iCloud downloads and deliveries, local media copies, upload bundles | `delivery` |
| Naver blog publishing, references, comment records, GIFs | `blog` |
| Blog neighbor outreach records and the scheduled outreach run | `blog-outreach` |
| Instagram insights and YouTube metrics | `insights` |
| The Edits app | `edits` |
| Transcribing audio, video or a YouTube episode, and API credits | `transcription` |
| Shared input forms | `forms` |
| Image and frame analysis of a project folder | `analysis` |
| Built-in schedules of the app | `scheduler` |
| The after-work autopilot queue | `autopilot` |
| The unified store (`reels.sqlite`) and its migration | `store` |
| YAML production workflows | `workflow` |
| Local content evidence, reference search and AI usage warehouse | `warehouse` |

For warehouse-only analysis go straight to `reels help agent warehouse`; app status is not required.

## Start

1. `reels status`: `data.app.online` says whether the app can be called. It exits 0 either way. When it is `false`, tell the user (or the agent that asked) that Reels Dashboard is not open. Never launch the app yourself.
2. `reels doctor` when something is off: read-only checks of runtime, profile, app, the `~/.local/bin/reels` launcher and `PATH`, each with a `fix` the CLI never applies.
3. `REELS_USER_DATA` selects the app profile. Leave it unset to use the app's normal profile; set it only when you were told to use another one.

Commands that work without the app: <!-- cli:offline -->`prepare-media`, `work-copy`, `collect-instagram-insights`, `autopilot`, `blog-outreach`, `briefing-draft`, `report`, `store`, `warehouse`<!-- /cli -->. So do `status`, `doctor`, `tools`, `help` and `completion`. Every tool needs the app, and `reels workflow` needs the workflow server that the app runs.

## Discover

- `reels tools [--group <id>]`: every tool with its command, summary, group and effects: `readOnly`, `destructive` (replaces or removes something) and `openWorld` (reaches outside this Mac). An effect describes the tool; it is not the user's approval. The groups are <!-- cli:groups -->`editor`, `render`, `content`, `photos`, `delivery`, `forms`, `analysis`, `blog`, `planning`, `edits`, `insights`, `transcription`, `scheduler`<!-- /cli -->.
- `reels tools <name>`: input schema, generated flags, an example. Read it before calling a tool the first time; do not guess field names.
- A tool can be named `reels_get_project`, `get_project` or `get-project`. Flags come from the schema: `expectedUpdatedAt` is `--expected-updated-at`. Objects and arrays take JSON. A boolean flag has no value: `--enabled` turns it on, `--no-enabled` off. A value starting with a dash needs `=`. A tool that reads one thing also takes its id alone (`reels get-content <id>`); a write takes flags only. For a whole input use `--input <json|->` or `--input-file <path>`, one input source only.

## Ids

`reels list-projects --view summary` returns two lists; do not guess which:

- `.data.editorProjects[].id` (`<uuid>`): editing projects, for `get-project`, `update-project`, `preview-frame`, `start-render`.
- `.data.dashboard.projects[].id` (`<string>`): content cards, for `get-content`, `upsert-content`, `set-publication` and the other content tools.

Find one with `--query <part of the title or id>`: the summary has 100 cards and the 10 latest editing projects, with `total`, `nextOffset` and `editorProjectsTotal` for the rest. The summary is the default; `--view full` is every stored field, over 400,000 characters.

The help of a tool (`reels <command> --help`) says which kind its `--project-id` takes. For a content card, `--content-id` is the same flag.

## Revisions: read before every write

A write that takes a revision needs the one you last read. The CLI never fills it in, and a write with an old revision is rejected rather than overwriting someone else's change.

| Writes | Revision to pass | Where it comes from |
| --- | --- | --- |
| `update-project`, `set-cover-source`, `preview-frame`, `start-render` | `--expected-updated-at` | `.data.updatedAt` of `get-project` (the editing project) |
| Content card writes: `upsert-content`, `set-publication`, `set-pitches`, `decide-pitch`, `merge-projects`, `link-project-edit`, `set-source-board`, `set-project-outbound`, `start-icloud-delivery`, `create-clip-upload-bundle` | `--expected-updated-at` | the dashboard revision: `.data.updatedAt` of `get-content` or `get-source-board`, or `.data.dashboard.updatedAt` of `list-projects` |
| `update-blog-comment`, `remove-blog-comment` | `--expected-updated-at` | that comment's `updatedAt` from `list-blog-comments` or `create-blog-comment` |
| `form-save`, `form-apply` | `--expected-revision` | `form-get` |
| `start-analysis`, `correct-analysis`, `run-analysis-selection`, `update-analysis-selection` | `--expected-revision` | `search-analysis` / `get-analysis-selection` |
| `sync-planning` | `--expected-updated-at` | `get-planning` |

Use the revision a write returns for the next write. `reels tools <name>` shows whether a tool takes one; `cancel-render`, `import-video`, `set-cover-preferences` and `open-project` do not.

On exit 5 (`STALE_*`) someone else wrote first: run the `next` read, check that your change still makes sense on top of theirs, then write with the new revision. Never loop on a stale write.

## Sharing the app with other agents

- One app, one profile, many agents. Revisions keep writes from overwriting each other; exit 6 (`EDITOR_BUSY` and other `*_BUSY`) means the user or another agent holds work in progress. Wait and read again; do not work around it.
- `get-app-state` shows what is open and unsaved in the editor. Do not open, close or reset a project someone else is working on unless the user asked.
- Write only the fields your job owns. `set-publication` changes one channel; prefer it to a full `upsert-content`.
- Outward actions (publishing, uploading, sending, `run-schedule-now`) need the user's explicit request for that item. Recording state (`set-publication`, comment records) is not the same as doing it: record `published` only after the live post is confirmed.
- Photos originals are never moved or deleted by an agent. "Organize" or "정리" never means delete.

## Output contract

stdout is one line of JSON, including errors and help. `reels <command> --help` shows a command, and `reels <command> <action> --help` one action of `autopilot`, `blog-outreach`, `briefing-draft`, `store`, `warehouse` or `workflow`. stderr is for people. No prompts or colors. The exceptions: `blog-outreach` prints its records' own lines (see `reels help agent blog-outreach`), and `reels help --plain`, `reels tools --plain`, `reels warehouse schema --plain` and `reels completion` print text, and `reels warehouse query --plain` prints indented JSON.

- Success: `{"ok":true,"tool":"…","data":…}`. An answer of more than 30,000 characters also has `warnings` before `data`; the `use` of `LARGE_OUTPUT` is the same read with a shorter answer.
- Failure: `{"ok":false,"error":{"code","message","exitCode","retry","writeOutcome",…}}`, sometimes with `next`, `hint`, `issues`, `usage` or `didYouMean`.
- `retry`: `safe`, `fix_input`, `refresh_first`, `wait`, `inspect_first` or `no`.
- `writeOutcome`: `not_applied` (nothing changed, so correct the cause and call again), `applied`, `unknown` or `none` (read-only).
- `next`: commands you can run as they are. `hint`: advice that is not a command.

**When `writeOutcome` is `unknown`, never retry the write.** The app may have applied it, or part of it. Run the `next` read first and decide from the state you see; without a `next`, do what `hint` says to check. Treat an empty stdout from a write the same way.

Exit codes (`reels help exit-codes` has all of them): 0 ok, 2 refused input or an output file that already exists (nothing changed), 3 app or workflow server offline (nothing sent), 4 not found, unavailable or another app error, 5 stale revision or mismatched data, 6 busy, 7 outcome unknown, 8 job failed, 9 job cancelled, 10 time limit reached (with a `jobId` the job keeps running), 11 local file or program failed. Branch on `retry` and `writeOutcome`; the number is only a coarse group.

## More

This guide and its topics come from `reels help agent` and match the installed CLI version. Full documentation lives in the Reels Dashboard repository: `docs/cli-usage.md` (CLI contract) and `docs/mcp-usage.md` (what each tool does).
