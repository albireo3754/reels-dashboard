# `reels` CLI

`reels` lets an agent work with Reels Dashboard from a shell. It is a thin client: it reuses the MCP tool definitions and the same private Unix socket, so every MCP tool is available and the two cannot drift apart. Electron still owns projects, Photos access and render jobs. Production workflows are the one part with another route: [`reels workflow`](#production-workflows) asks the local workflow server over HTTP. The CLI has no project store, no render queue and no retry logic, and it never launches the app.

## Setup

```sh
npm run build:desktop
node /absolute/path/to/reels-dashboard/dist-cli/reels.mjs status
```

`dist-cli/reels.mjs` is a single self-contained file that runs from any directory with Node 22.12 or later. To get a `reels` command, run `npm link` once in the repository and check it with `command -v reels`, or call the file by its absolute path. The file is executable, so an alias or symlink also works.

### Installed with the app

The packaged app ships the bundle as `Contents/Resources/cli/reels.mjs`. Each time the packaged app starts (not the Dev build, not background QA), it writes `~/.local/bin/reels`, a small `sh` launcher that runs the bundle with the app's own executable under `ELECTRON_RUN_AS_NODE=1`. A separate Node install is not needed, and the command always matches the installed app version. If the app moves, the next launch rewrites the path.

The launcher carries the line `# reels-dashboard-managed-cli`. The app writes `~/.local/bin/reels` only when that file is missing or carries the marker. A symlink, such as one from `npm link` to a checkout, or a script of your own is never replaced: remove it once to switch to the app's launcher. The result is logged as `[cli-install] installed|updated|unchanged|skipped`. `~/.local/bin` must be on `PATH`. Code: `src/agent/cli/cli-install.ts`; the marker and the launcher text live in `src/agent/cli/cli-launcher.ts`, which [`reels doctor`](#diagnostics) also reads. `reels doctor` checks this setup.

`REELS_USER_DATA` selects the app profile, as it does for the MCP server. Without it the CLI uses the normal application-support directory. A relative value needs the working folder: if that folder is gone, tools exit 2 and `reels status` reports `reason: "user_data_unresolved"`.

## Commands

| Command | Needs the app | Purpose |
| --- | --- | --- |
| `reels status [--timeout <s>]` | no | Whether the app can be called. Exit 0 even when it cannot, or when it answers with an error. Default limit 5 s. |
| `reels doctor [--timeout <s>]` | no | Read-only [setup checks](#diagnostics): runtime, profile, app, launcher and `PATH`. Exit 0 whatever it finds. Default limit 5 s for the app check. |
| `reels tools` | no | Every tool with its command, effects (`readOnly`, and `destructive` or `openWorld` when they apply), summary and `group`, plus the built-in commands that do work (`builtins`, each with `needsApp` and either its effects or its `actions` with theirs) and the domain groups (`groups`: `id`, `summary`, `count`). |
| `reels tools --group <id>` | no | Only `group`, `count` and `tools` of one [group](#tool-groups). The guidance, built-in commands and group list are in `reels tools`. |
| `reels tools <name\|slug>` | no | Input schema, generated flags, CLI options, an example and the tool's `group`. |
| `reels <slug> [options]` | yes | Any tool. `reels_get_project` is `reels get-project`. |
| `reels call <name\|slug> [options]` | yes | The same, by full tool name. |
| `reels workflow <list\|context\|get\|validate-definition\|create\|submit\|restart\|followups-open\|recall-read\|recall-append\|experience-save\|experience-media\|execute\|job\|stop\|capabilities>` | yes | [Production workflows](#production-workflows): the actions of the `reels_workflow_*` MCP tools, on the workflow server the app runs. |
| `reels prepare-media ...` | no | [Local media copy](#local-media-copy). |
| `reels work-copy ...` | no | [Working copies](#working-copies) from card footage or local files. |
| `reels autopilot <status\|inbox\|tick\|run --manual\|today\|resolve\|pause\|resume\|refresh-linear\|connect-linear\|disconnect-linear>` | no | After-work queue and the automatic tick: at most 3 automatic reservations, manual runs unlimited, one item for today. Contract, config and scheduling: [autopilot.md](autopilot.md). `AUTOPILOT_BUSY` (another tick holds the lock) exits 6. `refresh-linear` and `connect-linear` fail with a `LINEAR_*` code and exit 4; `connect-linear` refuses to run outside a terminal (exit 2) and never prints or accepts the key as an argument. |
| `reels blog-outreach <init\|ingest\|candidates\|score\|select\|result\|neighbor\|export\|start\|grade\|vote\|neighbor-sync>` | no | Blog neighbor outreach records in `<profile>/blog-outreach/outreach.sqlite`, run with `bun` (`REELS_BUN`, `PATH`, `~/.bun/bin/bun`). stdout is the records' own `{"ok": …}` line (rejection: exit 1; argument error: exit 2 with usage on stderr), not a reels document; `start`/`vote` (the scheduled run, ported from run.py) print run.py's plain line instead, and `neighbor-sync` (neighbor_sync.py) its JSON line; reels' own errors (`BUN_NOT_FOUND`, `RUNNER_NOT_FOUND`) exit 11. `result` also answers to `finish`. `grade` prints one JSON line with optional API-credit grades (off by default) and never votes. See [pipelines/blog-outreach-bun/README.md](../pipelines/blog-outreach-bun/README.md). |
| `reels collect-instagram-insights [--source manual\|scheduled]` | no | One Instagram insights collection into the profile without the app; waits until saved and never retries. See [headless collection](#instagram-one-shot-headless-collection). |
| `reels briefing-draft put --project-id <id> --video <file> [--cover <file>] [--copy-file <file>] [--document <file>] [--transcode auto\|always\|never] [--no-link] [--dry-run] [--verify-download]`, `reels briefing-draft status --project-id <id>` | no | One card's [web draft](#briefing-web-draft) on the mobile briefing site: upload, verify, link to the card; `status` reads it back. Only the card link needs the app; without it the upload still happens. |
| `reels warehouse <sync\|status\|schema\|query\|search\|ingest-ref\|log-decision\|log-failure\|lookup-failure> [--db PATH]` | no | The private [analytics warehouse](warehouse.md) `<profile>/warehouse.sqlite`: `sync` rebuilds it from read-only sources, `schema` prints the AGENTS map, `query`/`search` read it with time and size limits, `ingest-ref` appends a reference to its journal, `log-decision`/`log-failure` an agent's decision or failure, and `lookup-failure` finds a recorded failure like the one at hand. See [Local analytics warehouse](#local-analytics-warehouse). |
| `reels report [--out <path>] [--now <iso>]` | no | The current progress as one self-contained HTML file for people and other sessions, with the same report embedded as JSON. Default `<profile>/reports/status.html`; replaces only a file it wrote (`OUTPUT_EXISTS`, exit 2, otherwise). Reads only. See [status-report.md](status-report.md). |
| `reels store migrate --dry-run\|--apply\|--verify [--link <runId>=<projectId>]... [--accept-missing-run <runId>]... [--workflow-data <dir>]`, `reels store status`, `reels store link-run <runId> <projectId>` | no | The [unified store](unified-store.md) `<profile>/reels.sqlite`. `migrate` moves dashboard.json, workflow run records, input forms and blog-results.json into it: `--dry-run` reports and writes nothing, `--apply` backs the sources up to `<profile>/store-backups/<time>/` and creates the store (a rerun with the same sources is `unchanged`; a store that already differs is `STORE_DIVERGED`, exit 5), `--verify` compares it with the sources (`STORE_MISMATCH`, exit 5). Every mode refuses while the app runs (`APP_RUNNING`, exit 6). `status` shows counts, unlinked runs and each card's derived run progress. `link-run` keeps `RUN_NOT_FOUND` and `PROJECT_NOT_FOUND` (exit 2, `next` lists the ids). A store that is not there is `STORE_MISSING` (exit 2, `next` is the dry run), one that is damaged or from a newer app `STORE_UNREADABLE` (exit 11), and one another process is writing `STORE_BUSY` (exit 6). |
| `reels`, `reels --help`, `reels <command> --help`, `reels <command> <action> --help`, `reels help [<command> [<action>]]`, `reels --version` | no | Help and version. A command with actions, such as `reels store`, lists them when it is called alone; the page of one action has every option of it. |
| `reels help <group>` | no | The tools of one [group](#tool-groups), as `reels tools --group <group>` prints them. |
| `reels help exit-codes` | no | The exit codes as text and as `data.exitCodes`, for when this file is out of reach. |
| `reels help agent [<topic>]` | no | The [agent guide](#agent-guide) for this version as `data.guide` (Markdown), with `data.name`, `data.version` and the topic list `data.topics`; with a topic, the guide for that job. |
| `reels help --plain [<topic\|command\|tool>]` | no | The same help as [text for people](#text-for-people) instead of JSON. For a tool, `reels tools --plain <tool>` prints the same page. |
| `reels tools --plain [<name\|slug> \| --group <id>]` | no | The tool list grouped by domain, or one tool's usage, flags, example and group, as [text for people](#text-for-people). |
| `reels completion <bash\|zsh\|fish>` | no | A [shell completion](#shell-completion) script as text. Installs nothing. |

### Agent guide

The guide has two layers, so an agent reads only what its job needs:

- `reels help agent` prints [`skills/reels-cli/SKILL.md`](../skills/reels-cli/SKILL.md), the core every agent needs (start, ids, the revision table, sharing the app with other agents, the output contract): `{"ok":true,"data":{"guide":"<markdown>","name":"reels-cli","version":"0.1.0","topics":[{"id","title","summary","command"}]}}`.
- `reels help agent <topic>` prints one job's guide from [`skills/reels-cli/topics/<topic>.md`](../skills/reels-cli/topics): `{"ok":true,"data":{"topic","title","guide","name","version"}}`. The topics are `analysis`, `autopilot`, `blog`, `blog-outreach`, `content`, `delivery`, `editing`, `edits`, `forms`, `insights`, `photos`, `scheduler`, `store`, `transcription`, `warehouse` and `workflow`. The name of a [tool group](#tool-groups) opens the topic that covers it (`editor` and `render` open `editing`, `planning` opens `content`), and `data.topic` says which one was printed. An unknown topic exits 2 with the list. `--plain` prints either as Markdown text.

The build embeds every file in `dist-cli/reels.mjs`, so the guides always match the installed CLI and need no repository; from source the CLI reads the files. The last line of `reels --help` points agents to them. Edit the files, not a copy, and rebuild. `tests/unit/reels-agent-guide.test.ts` fails when a guide names a command or flag the CLI does not have, when the core guide's job table and the topic files disagree, when the revision table names a tool without that revision flag, or when a list of topics, groups or commands that work without the app misses one, here or in the README and the other agent documents.

An agent runtime that installs skills per agent (such as OpenBot) should install a thin skill that runs `reels help agent` and the topics of that agent's role, not a copy of these files: a copy goes stale when the app updates. See [agent roles](agent-roles.md).

A tool can be named as `reels_get_project`, `get_project` (the form the guidance text uses) or `get-project`, in every place that takes a tool name.

`reels publish-blog --project-id <ID> --mode now` starts a Herdr task for the project's saved blog manuscript. For a booking, pass `--mode scheduled --scheduled-at <YYYY-MM-DDTHH:MM:SS+09:00>`. The command returns the Herdr terminal and space. Check that task for the verified outcome. See [blog publishing](blog-workspace.md#정본-편집기에서-발행-요청).

### Text for people

`--plain` is not a global option, so a tool flag such as `reels photos-search --text` keeps its meaning. It belongs to `reels help` and `reels tools`; `reels warehouse schema` and `reels warehouse query` have [their own](#local-analytics-warehouse), and on any other command it is a usage error (exit 2). The exceptions are `--help` and `--version`, which are read before anything else: `reels --help --plain`, `reels --version --plain` and `reels status --help --plain` ignore `--plain` and print their JSON with exit 0. For help as text use `reels help --plain [<command>]`. Agents should keep reading the JSON forms.

- `reels help --plain`: the top-level help. `reels help --plain <command>` prints that command's help text; `--plain` may come before or after the name.
- `reels help --plain <tool>` and `reels tools --plain <tool>`: the page `reels <tool> --help` has as JSON. It has the usage, an example, every flag with its type, allowed values, format, default and whether it is required, what an id names and where to read one, the CLI options and the group.
- `reels tools --plain [--group <id>]`: the built-in commands, then each group as `<id>: <summary> (<count>)` followed by `  reels <slug>  <summary>` lines, each ending in its marks: `(read-only)`, `(destructive)`, `(open-world)`.
- `reels help --plain <group>`: that group's part of `reels tools --plain`.
- `reels help --plain exit-codes`: the exit code table with names. `reels help --plain agent`: the Markdown guide as it is.

### Shell completion

`reels completion bash`, `zsh` or `fish` prints a completion script on stdout: the first word completes to the commands, tool slugs, `--help` and `--version`; after `help` come help topics, commands, tools and groups; after a command or a tool (also as `call <tool>`) come its own flags for a word that starts with `-`; after `--group` come the group ids. Any other word past the command, and the value of a flag that takes one (such as `--out` or `--selection`), gets the command's own words (help topics, tool names, shells) or else the shell's file-name completion, so paths still complete. The script is generated when the command runs from the built-in commands and the tool schemas, so it matches the installed CLI version. It is static: re-run it after updating the app. The CLI installs nothing and never edits shell files; a person sets it up once, for example:

```sh
# bash: in ~/.bashrc (eval works in the macOS /bin/bash 3.2, where source <(...) silently loads nothing)
eval "$(reels completion bash)"
# zsh: save it on $fpath before compinit runs (the folder is an example)
reels completion zsh > ~/.zfunc/_reels   # with fpath=(~/.zfunc $fpath) in ~/.zshrc
# fish
reels completion fish > ~/.config/fish/completions/reels.fish
```

A missing or unknown shell exits 2 with `didYouMean` and the valid shells. The bash and zsh scripts are checked with `bash -n` and `zsh -n` in the tests; the fish script is checked only where `fish` is installed.

### Tool groups

Every tool belongs to one domain group, so an agent can read a short list instead of all of them: `reels tools --group render`. Groups are a filter of `reels tools`, not commands: a group tried as one (`reels render`) exits 2 with the list as `next`. The MCP tool definitions do not carry them. The ids are `editor`, `render`, `content`, `photos`, `delivery`, `forms`, `analysis`, `blog`, `planning`, `edits`, `insights`, `transcription` and `scheduler`; `data.groups` lists each with its summary and tool count, and `reels <slug> --help` ends with the tool's group. A unit test fails when this sentence and the CLI's group list disagree. An unknown id exits 2 with `didYouMean` and the valid ids in the message. `--group` does not combine with a tool name, and `reels tools` still rejects any other option with exit 2.

Flags come from the tool's input schema: `expectedUpdatedAt` is `--expected-updated-at`. Strings and enums pass through, numbers are converted, and objects and arrays take JSON. A boolean is a flag without a value: `--enabled` is true and `--no-enabled` false. `--enabled=false` and `--enabled false` are refused with those two in the message. A value starting with a dash needs `=`, as in `--after-revision=-1`. Repeating a flag is an error. `--help` and `-h` mean help only as options of their own: as the value of another option they are a usage error, so `--patch --help` exits 2 and never reads as a successful write. Usage lines and `reels tools <name>` show allowed values and formats, as in `--kind <video|cover>`, `--project-id <uuid>`, `--folder <abs-path>` and `--date <YYYY-MM-DD>`. In `flags`, a format that has no name of its own keeps its regular expression in `pattern`. `inputSchema` is the MCP schema unchanged, so it still carries Zod's `starts_with`.

### Cards and editing projects in one list

`reels list-projects` returns every stored field of every card, which can pass 400,000 characters. Agents read the summary instead:

```sh
reels list-projects --view summary                        # 100 cards, unfinished work first
reels list-projects --view summary --query <text>         # by a part of the title or id
reels list-projects --view summary --offset 100           # nextOffset of the page before
```

| Field of `.data` | Summary | `--view full` (the default) |
| --- | --- | --- |
| `view` | `"summary"` | not there |
| `dashboard.updatedAt` | the dashboard revision | the same |
| `dashboard.projects[]` | `id`, `title`, `stage`, `state`, and where they say something `kind` (`operation`), `priority`, `needsUserReview`, `scheduledPast`, `channels` (`{"blog":"planned"}`) and `progress` (the open workflow run in one line) | every stored field, in the stored order |
| `dashboard.total`, `dashboard.nextOffset` | how many cards match, and where the next page starts (`null` at the end) | not there |
| `projectStates[]`, `projectProgress[]` | not there: each card has its own | one entry per card, or per card with a run |
| `editorProjects[]` | the 10 latest, with `editorProjectsTotal` | all |
| `instagramReels` | the counts and the 10 latest `items`, without `captionHead` | all `items` |

`--query` ignores case and Unicode form, and narrows the cards and the editing projects, not the Reels. Use it to see whether a card exists: one that is missing from a page may be on the next. `--limit` and `--offset` count cards, in both views. Files, post links and dates of one card are in `reels get-content`. The code is `src/domain/content/project-list.ts`.

Three more reads outgrow a shell tool and take `--limit` and `--offset`: `forms-list`, `list-project-edits` and `get-instagram-insights` (its `snapshot.media`). With either flag the answer gains `total` and `nextOffset`, and `list-project-edits` puts its list under `edits`. Without them the answers are what they were.

Read `.data.instagramReels` in `reels list-projects --view full` for the connected owner's latest cached Reels, newest first. The MCP equivalent is `reels_list_projects` with `{"view":"full"}` → `instagramReels`. For the Reels alone run:

```sh
reels list-projects --view full | jq '.data.instagramReels | {status, asOf, mayBePartial, total, unlinked, items}'
```

Each item has a shortcode, permalink, publication time, caption head, display title and matching production project IDs. An empty `projectIds` array includes mobile posts without a linked card. Multiple IDs indicate duplicate links. Match by shortcode across public URLs and published Instagram links. The list never creates a card. Only `available` has counts. `no_snapshot`, `unavailable` and `read_error` leave the board usable with unknown counts. Check `asOf` and `mayBePartial` before drawing conclusions from missing posts. This read does not refresh Instagram or read a token file.

A flag has one name, the one in usage, and a few more ways to give an id:

- `--content-id` is `--project-id` where that is a content card.
- `--id` is the id flag of a tool with exactly one required id, such as `--job-id` of `get-render-job`.
- A tool that reads one thing also takes its id alone: `reels get-content <id>`. These are `get-content`, `get-source-board`, `get-project`, `get-render-job`, `get-slowmo-job`, `get-icloud-download-job`, `get-icloud-delivery`, `get-publish-readiness`, `form-get`, `form-results`, `search-analysis` and `get-analysis-selection`. A write takes flags only and answers a lone word with exit 2.

They are the same input field, so two of them together count as a repeated flag. `flags` of `reels tools <name>` lists them for each flag as `aliases`, `off` (the `--no-` form) and `positional`, with `idKind` for what an id names and `replacedBy` on an older form that usage leaves out (`--weekly-target` of `sync-planning`).

`--project-id` covers two kinds of id, and the flag shows which one a tool takes. `<uuid>` is an editing project: `.data.editorProjects[].id` of `reels list-projects --view summary`. `<string>` is a dashboard entry: `.data.dashboard.projects[].id` of the same command, or the `id` from `reels prepare-media --list`.

| Option | Applies to | Behavior |
| --- | --- | --- |
| `--input <json\|->` | any tool | The whole input as JSON. `-` reads stdin. |
| `--input-file <path>` | any tool | The whole input from a file. |
| `--timeout <s>` | any tool | Limit for one whole app call, including reading its answer, up to 180 (the default). Also applies to each `--wait` poll. |
| `--out <path>` | image tools | Required. A new file for the image. |
| `--wait` | `start-render`, `get-render-job`, `start-slowmo`, `get-slowmo-job`, `start-icloud-download`, `get-icloud-download-job` | Wait until the job is terminal. See [Jobs](#jobs-and---wait). |
| `--wait-timeout <s>` | with `--wait` | Stop waiting after this long, up to 2147483 (a timer cannot hold more). Default: no limit. |

Use one input source: schema flags, `--input` or `--input-file`. With none, the input is `{}`. stdin is read only for an explicit `-`, and a terminal stdin is a usage error. Input over 2 MiB is rejected. Input is validated against the schema before the app is called, and the validated value (with defaults applied) is what is sent.

## Output

stdout is one line holding one JSON document, including for failures, `--help` and SIGHUP, SIGINT or SIGTERM at any point of a command. Four things can still leave it empty: SIGKILL, SIGQUIT (which keeps its core-dump meaning), a signal in the first moments before the CLI has finished loading, and a second signal after the first. Treat an empty stdout from a write as `writeOutcome: "unknown"`. If the document cannot be written in full, for example on a full disk, the CLI says so in one stderr line and exits non-zero, keeping the command's own failure code and using 11 if the command had succeeded. stdout then holds cut-off JSON, so treat it like an empty one. A reader closing the pipe early is not such a failure. stderr carries a one-line diagnostic and `--wait` progress for people; `--help` writes only to stdout. There are no prompts, colors or spinners.

The only exceptions are opt-in: `reels help --plain ...`, `reels tools --plain ...` and `reels warehouse schema --plain` write plain text instead of the JSON document, `reels warehouse query --plain` writes the result as indented JSON without the envelope, and `reels completion <shell>` writes a shell script. `reels blog-outreach` prints its own lines. Nothing else writes text, every command's `--help` included, and without `--plain` `help` and `tools` print JSON as before. A failure of any of them, including a bad `--plain` form or an unknown shell, is still the one-line JSON document with its usual exit code, and text that cannot be written in full exits 11 like JSON does.

```json
{"ok":true,"tool":"reels_get_project","data":{"id":"…","updatedAt":"…"}}
{"ok":false,"tool":"reels_update_project","error":{"code":"STALE_PROJECT","message":"…","exitCode":5,"retry":"refresh_first","writeOutcome":"not_applied","next":["reels get-project --project-id <id>"]}}
{"ok":false,"tool":"reels_update_project","error":{"code":"INVALID_INPUT","message":"--project-id (projectId): Invalid UUID","exitCode":2,"retry":"fix_input","writeOutcome":"not_applied","issues":[{"path":["projectId"],"message":"Invalid UUID"}],"usage":"reels update-project --project-id <uuid> …"}}
```

`warnings` is there only when there is one, and always before `data`, so a cut preview still shows it. The one code so far is `LARGE_OUTPUT`, on an answer of more than 30,000 characters, about where an agent's shell tool cuts. `use` is the same read with a shorter answer; without it, save the output to a file or pick fields with `jq`.

```json
{"ok":true,"tool":"reels_list_projects","warnings":[{"code":"LARGE_OUTPUT","message":"…","use":"reels list-projects --view summary"}],"data":{…}}
```

`data` is the app's result unchanged, or `null` when there is none. Errors may also carry `reason`, `issues`, `usage`, `didYouMean`, `next`, `hint`, `jobId` and `job`. `didYouMean` has up to three near names for an unknown command, tool, group, topic or flag, and is empty when nothing is near. For a command the order of the words does not matter, and a tool also goes by its group: `list-forms` finds `forms-list` and `edits-publish` finds `publish-instagram`. Nothing guessed is ever run. For `INVALID_INPUT` the message names the first failed field and how many more follow; `issues` lists them all.

The commands that work without the app read their arguments one way: options come after the action word, each at most once unless its help says repeatable, and a mistake names the option or argument and answers with the `usage` of that action. An unknown action lists the ones there are, with the near ones in `didYouMean`. `blog-outreach` checks only its action word; the Bun program judges the rest.

- `retry`: `safe`, `fix_input`, `refresh_first` (read again first), `wait` (the app is busy), `inspect_first` (check state before doing anything), `no`.
- `writeOutcome`: `not_applied`, `applied`, `unknown`, or `none`. Read-only tools always report `none`.
- `next`: always an array of commands you can run as they are, filled in from your input. With `--wait`, `retry` refers to the `next` command, never to starting the job again.
- `hint`: a sentence for anything that is not a command, such as opening the app or which field to read from a `next` command's output.

`reels status` when the app cannot be called:

```json
{"ok":true,"data":{"app":{"online":false,"reason":"no_connection_file"},"cli":{"version":"0.1.0"},"userData":"/absolute/profile","hint":"Open Reels Dashboard; this CLI never launches it."}}
```

`reason` is `no_connection_file`, `stale_connection`, `unsafe_connection_file`, `unresponsive` or `user_data_unresolved` (a relative `REELS_USER_DATA` with no working folder: `userData` is `null` and `hint` says what to fix). `online: false` means the app cannot be called right now, not that it is certainly closed. When online, `app` holds `reels_get_app_state`: `context`, `busy`, `runtime`, `jobs` (running renders), `slowmoJobs`, `icloudDownloads` and `deliveries`. If the app answers but cannot produce that state, `status` still exits 0 with `"app":{"online":true,"stateError":{"code":"…","message":"…"}}`.

## Diagnostics

`reels doctor` answers "why can't I, or an agent, use `reels` right now". It only reads: it stats files, reads the launcher, walks `PATH` without running anything, and asks the app for its state the same way `reels status` does, so the two never disagree about the app. It never launches the app, writes the launcher or changes `PATH`. It exits 0 for every state it can diagnose; a bad option exits 2.

| `id` | Checks | `ok: false` when |
| --- | --- | --- |
| `runtime` | Node version against `engines.node` in `package.json` (`>=22.12.0`); under the app's launcher it reports Electron as Node | the version is older |
| `profile` | The profile folder, from `REELS_USER_DATA` or the default | it cannot be resolved (`user_data_unresolved`) or is not a folder |
| `app` | The `reels status` verdict | the app cannot be called, or answers without its state. `null` when the profile is unresolved |
| `app_version` | Always `null`: the app does not report its version to the CLI | never |
| `launcher` | `<HOME>/.local/bin/reels`: `missing`, `managed` (carries the marker; with its `bundle` and `executable`), `foreign` (a file of your own) or `symlink` (with its `target`) | missing with no other `reels` on `PATH`, managed but its bundle is gone or the executable it runs (the app's Electron binary) is missing or not executable, or a dangling symlink. `null` for a foreign file, a working symlink, or a missing launcher while another `reels` is on `PATH` |
| `launcher_bundle` | Whether the bundle this process runs (`process.argv[1]`) is the one the launcher runs, after resolving symlinks | they differ. `null` when there is nothing to compare |
| `path_dir` | `<HOME>/.local/bin` is a `PATH` entry | it is not. `null` when there is no launcher and another `reels` is on `PATH` (such as `npm link`) |
| `path_command` | The first executable `reels` on `PATH` (absolute entries only) | there is none, or another one comes before the launcher |

`ok: null` means the check could not decide. `healthy` is true when no check is `false`. `fix` is advice for a person or agent, such as opening the app or editing `PATH`; the CLI never applies it, and `doctor` has no `next`. The result also carries `cli` (`version`, `bundle`, `node`, and `electron` under the launcher), `userData`, `app` as `reels status` prints it, `launcher` and `command` (`onPath`, `binDir`, `binDirOnPath`).

With the app closed and no launcher installed (`checks` shortened):

```json
{"ok":true,"data":{"healthy":false,"checks":[{"id":"runtime","ok":true,"detail":"Node 22.12.0; needs Node >=22.12.0."},{"id":"app","ok":false,"detail":"Reels Dashboard cannot be called (no_connection_file).","fix":"Open Reels Dashboard; this CLI never launches it."},{"id":"app_version","ok":null,"detail":"Unknown: the app does not report its version to the CLI. …"},{"id":"launcher","ok":false,"detail":"/Users/example/.local/bin/reels does not exist.","fix":"Open the packaged Reels Dashboard once; it writes ~/.local/bin/reels on launch. This CLI never launches it."},{"id":"path_dir","ok":false,"detail":"/Users/example/.local/bin is not on PATH.","fix":"Add ~/.local/bin to PATH."}],"cli":{"version":"0.1.0","bundle":"/absolute/dist-cli/reels.mjs","node":"22.12.0"},"userData":"/absolute/profile","app":{"online":false,"reason":"no_connection_file"},"launcher":{"path":"/Users/example/.local/bin/reels","state":"missing"},"command":{"onPath":null,"binDir":"/Users/example/.local/bin","binDirOnPath":false}}}
```

Code: `src/agent/cli/doctor.ts` and `doctor` in `src/agent/cli/builtins.ts`.

## Exit codes

| Code | Meaning | Error codes | `writeOutcome` for writes | `retry` |
| --- | --- | --- | --- | --- |
| 0 | Success | Includes offline `status`, every `doctor` result and a completed `--wait` | | |
| 1 | CLI bug | `INTERNAL` | `unknown` | `no` |
| 2 | Refused input or an output file that already exists; nothing changed | From the CLI, before anything is sent: `USAGE`, `UNKNOWN_TOOL`, `INVALID_JSON`, `INVALID_INPUT`, `REQUEST_TOO_LARGE`, `OUTPUT_EXISTS` for `--out`, and every `prepare-media` refusal before the destination exists. From the app: `INVALID_INPUT`, an input it cannot use (`INVALID_POST_URL`, `INVALID_RESOURCE`, `GIF_RANGE`, `SLOWMO_SOURCE`, `UPLOAD_SELECTION`, …) and a name already taken (`OUTPUT_EXISTS`, `GIF_OUTPUT_EXISTS`, `SLOWMO_OUTPUT_EXISTS`, `EDITS_OUTPUT_EXISTS`, `DUPLICATE`, `FORM_ID_CONFLICT`) | `not_applied` | `fix_input` |
| 3 | App offline | `APP_OFFLINE`; `WORKFLOW_OFFLINE` when no workflow server answers `reels workflow` | `not_applied` | `safe`, after opening the app |
| 4 | Not found | `CONTENT_NOT_FOUND`, `EDITOR_PROJECT_NOT_FOUND`, `RENDER_JOB_NOT_FOUND`, `SCHEDULE_NOT_FOUND`, `PITCH_NOT_FOUND`, `PROJECT_MERGED`, …; `next` lists the ids that exist | `not_applied` | `fix_input` |
| 4 | Unavailable | `UNSUPPORTED`, `UNKNOWN_TOOL` (from the app, which needs rebuilding), `INSUFFICIENT_SPACE`, `OUTBOUND_NOT_CONFIGURED`, `*_NOT_CONNECTED`, `EDITS_UNAVAILABLE`, `*_MERGE_CONFLICT`, … | `not_applied` | `no` |
| 4 | Not classified | Any other code, or `TOOL_ERROR` for an error without one | `unknown` | writes `inspect_first`, reads `no` |
| 5 | Out of step | An old revision: `STALE_*`, `stale-index-run` (Photos), `CONTEXT_REVISION_REQUIRED`. Saved data that does not match: `STORE_DIVERGED`, `STORE_MISMATCH`, and the warehouse's `SCHEMA_VERSION`, `EVENT_CONFLICT` | `not_applied` | `refresh_first` for a revision, otherwise `inspect_first` |
| 6 | Busy | `BUSY`, `*_BUSY`, such as `EDITOR_BUSY`, `BLOG_EXTRACT_BUSY`, `RENDER_SAVE_BUSY` | `not_applied` | `wait` |
| 7 | Outcome uncertain | `REQUEST_TIMEOUT`, `CONNECTION_LOST`, `RESPONSE_INVALID`, a stopped `warehouse` query (`QUERY_ABORTED`) | `unknown` | writes `inspect_first`, reads `safe` |
| 8 | Job failed | `RENDER_FAILED` for a render, `JOB_FAILED` for the others | `applied` | `no` |
| 9 | Job cancelled | `RENDER_CANCELLED` for a render, `JOB_CANCELLED` for the others | `applied` | `no` |
| 10 | Time limit reached | `WAIT_TIMEOUT`: the job in `jobId` is still running. `QUERY_TIMEOUT`: a `warehouse` query was stopped and nothing is left running | `applied`; `none` for a query | `safe` |
| 11 | Local file failure | `OUTPUT_WRITE_FAILED` (the app call succeeded, saving the image did not, and nothing is left at `--out`), `PREPARE_FAILED` (after the destination folder was created), `STORE_UNREADABLE` (the app's saved data is damaged, unreadable or from a newer app), `MEDIA_TOOLS_MISSING`, `TRANSCODE_FAILED` and `CREDENTIAL_UNAVAILABLE` (`briefing-draft`: FFmpeg or the bridge credential is missing), `BUN_NOT_FOUND` and `RUNNER_NOT_FOUND` (`reels blog-outreach` found no bun, or not the bundled `blog-outreach.js`; nothing ran). `WAREHOUSE_IO`, `JOURNAL_CORRUPT`, `RESULT_TOO_LARGE` (narrow the query) and the other local failures of `warehouse`. Also a stdout that could not be written, which has no document | `none`, `unknown`, `not_applied` | `safe`, `inspect_first`, `fix_input`, `no` |
| 129, 130, 143 | SIGHUP, SIGINT or SIGTERM before the input was sent | `INTERRUPTED` | `not_applied` | `safe` |
| 129, 130, 143 | SIGHUP, SIGINT or SIGTERM during an app call or a `prepare-media` copy, including the first call of a start command with `--wait` | `INTERRUPTED` | `unknown` | writes `inspect_first`, reads `safe` |
| 129, 130, 143 | SIGHUP, SIGINT or SIGTERM while `--wait` follows a job whose id it holds | `INTERRUPTED` | `applied` for the command that started it | `safe`, meaning the `next` command |

Read-only commands report `writeOutcome: "none"` in every row.

`not_applied` is a promise: every place in the app that throws such a code comes before the call's first write. Two calls have done something that leaves no trace to look for: `photos-find` has rebuilt the temporary date index when it answers `stale-index-run`, and `create-clip-upload-bundle` has already removed its unfinished folder. The codes and their kinds are in `src/agent/tools/model/error-codes.ts`; the CLI carries that list and reads the codes of an older app with it. A code that can follow a write stays out of that list and reads as `unknown`; `tests/unit/cli-error-codes.test.ts` names those with the reason and fails on a new code that is in neither. The number for each kind is set only in `src/agent/cli/outcome.ts`.

**Never retry a write while `writeOutcome` is `unknown`.** That covers exit 7, an interrupted call and an app error that is not classified: the app may have applied the write, or part of it, and may still be applying it. Inspect state first: `next` holds the read for that write, filled in from your input. Each tool declares its own: `reels get-project` for an editing write, `reels get-content` for a card write, `reels list-projects --view summary` for `import-video`, and with `--query <card id>` for `upsert-content`, `reels status` for `start-render`, whose running jobs it lists, and `reels get-app-state` for `start-slowmo`, `start-icloud-download` and `start-icloud-delivery`. Three writes leave nothing the app can list: `convert-gif`, `transcribe-audio` and `create-clip-upload-bundle`. They have no `next`; `hint` says which file or folder to look for.

On exit 5, `next` is the read that returns the current revision for that tool, whatever the `STALE_*` code is called, and `hint` names the field to take and the input it goes to. An editing project reads `get-project`, a card `get-content` (`upsert-content` searches `list-projects` for its id, because the card may not exist yet), a form `form-get`, planning `get-planning`, an analysis `search-analysis`, a selection `get-analysis-selection`, a comment `list-blog-comments` and a Photos group `photos-groups`.

When `--wait` fails after a job is known, the error carries the job id and the last known job. `writeOutcome` is `applied` for the command that started the job and `none` for the one that reads it, such as `get-render-job --wait`. `next` depends on the failure:

- `WAIT_TIMEOUT`, `INTERRUPTED` and a failed poll such as `APP_OFFLINE`: `next` resumes waiting.
- `RENDER_JOB_NOT_FOUND`, `SLOWMO_JOB` and `JOB_NOT_FOUND`: the job is gone, so `retry` is `no` and `next` lists the jobs there are: `reels status` for renders, `reels get-app-state` for the others.
- `RENDER_FAILED`, `RENDER_CANCELLED`, `JOB_FAILED` and `JOB_CANCELLED`: the job is finished, so there is no `next`.

## Writing safely

```sh
reels status
reels get-project --project-id <id>
# .data.updatedAt is the revision
reels update-project --project-id <id> --expected-updated-at <rev> --patch '{"cover":{"time":7.25}}'
# .data.updatedAt is the new revision
reels preview-frame --project-id <id> --expected-updated-at <rev> --kind cover --out /absolute/cover.png
reels start-render --project-id <id> --expected-updated-at <rev> --target video --output-path /absolute/new.mov --wait
```

The revision is always yours to supply. The CLI has no way to pick the latest one, because that would remove the conflict protection. On exit 5, read again, check whether your change still makes sense, then write with the new revision. On exit 6 with `EDITOR_BUSY`, unsaved UI work is being protected, so do not work around it.

Before `reels start-analysis`, follow [context intake](media-analysis.md#context-intake-before-every-analysis). See [MCP usage](mcp-usage.md) for what each editing tool does.

## Images

`preview-frame` and `form-media` require `--out`. The target is resolved against the working directory, its parent must exist and it must not exist. Both are checked before the app is called. The file is created with mode 0600 and never overwrites anything: the image goes to a hidden temporary file in the same folder and is hard-linked to the target, so `--out` is either complete or absent. That needs a file system with hard links; on one without, such as exFAT, the save fails with `OUTPUT_WRITE_FAILED` and `--out` must point somewhere else. A file that appears at the target while the app is working is kept and reported as `OUTPUT_EXISTS`. The result replaces the base64 field with `data.image: {path, mimeType, bytes}` and keeps the other fields.

Base64 never reaches stdout: a data URL in any other result becomes `{omitted: "data_url", mimeType, bytes}` with a warning on stderr. The JSON result does not show you the image, so open the saved file and look at it before claiming a visual change worked.

## Jobs and `--wait`

| Job | Start | Read, and wait for later | Stop | Find a lost id |
| --- | --- | --- | --- | --- |
| Render | `start-render` | `get-render-job` | `cancel-render` | `reels status`, `.data.app.jobs`, while it runs |
| Slow motion | `start-slowmo` | `get-slowmo-job` | `cancel-slowmo` | `reels get-app-state`, `.data.slowmoJobs`, by `outputPath` |
| iCloud download | `start-icloud-download` | `get-icloud-download-job` | `cancel-icloud-download` | `reels get-app-state`, `.data.icloudDownloads.jobs` |

A start returns a job at once. `--wait` prints the job id to stderr and polls once a second until the job is terminal; `.data` is then what the read command answers. `reels get-render-job --job-id <id> --wait` and its two siblings attach to a job later. Without `--wait`, reading a failed job is a successful read (exit 0); only `--wait` turns the job's state into an exit code. A download that ends `partial` lost some of its files, so it is a `JOB_FAILED`: `.error.job.totals` counts them and `.error.job.files[].error` says why. Those are the first 50 files, as in any read; page the rest with `--offset`.

Waiting never controls the job. SIGINT, SIGTERM and `--wait-timeout` end the wait and leave the job running. A failed poll ends the wait without retrying. The wait has no limit of its own; when your shell ends a command after some minutes, its SIGTERM still leaves `next`, the command that resumes the wait. Use the stop command to cancel. A signal that arrives before the app has returned the job id is an interrupted write, not an interrupted wait: see the exit code table.

## Production workflows

`reels workflow <action>` runs one action of the workflow server, the ones the `reels_workflow_*` MCP tools have. Both read one table, `src/agent/workflow/actions.ts`. The app runs the server; without the app, `npm run start:server` does. The address is `http://127.0.0.1:4318`, or `REELS_WORKFLOW_URL`. `REELS_USER_DATA` does not select a server. How to work through a run is in the [session skill](../skills/reels-workflow/SKILL.md), what the server does in [workflows.md](workflows.md).

```sh
reels workflow list --project-id <card>
reels workflow context <runId>
reels workflow create --input-file /abs/run-input.json
reels workflow submit --input - < result.json
```

- `context`, `get` and `restart` take a run id alone, `job` and `stop` a job id. The others take their fields as JSON with `--input <json|->` or `--input-file <path>`, and `--help` of the action lists the fields. The input is checked by the server's own schema before anything is sent (`INVALID_INPUT`, exit 2).
- `.data` is the server's answer, with two exceptions. `list` gives `total`, `nextOffset` and a summary of the newest 50 runs, because every run carries its definition and guide; `--limit` and `--offset` page through them and `--view full` gives every field. `experience-media` saves the image at `--out`.
- `get`, `create`, `submit` and `restart` answer with the whole run, often more than 30,000 characters. The `LARGE_OUTPUT` warning then names `reels workflow context <runId>`, which has what the next step needs.
- One request lasts at most 180 seconds. `execute` returns a job at once: `reels workflow job <jobId>` reads it, and while it runs `list` shows it as `runningJobId`.
- `npm run --silent workflow -- <action>` in the repository remains, for a machine without `reels` or with an older one. It prints the bare result without an envelope and exits 1 on any failure.

| Failure | Code | Exit | What to do |
| --- | --- | --- | --- |
| No server answers; nothing was sent | `WORKFLOW_OFFLINE` | 3 | Open the app, then call again. |
| No run or job has this id; no card has this `projectId` | `RUN_NOT_FOUND`, `JOB_NOT_FOUND`, `PROJECT_NOT_FOUND` | 4 | `next` lists the ids. |
| The run is at another task | `STALE_TASK` | 5 | Read `context`. With `writeOutcome: "applied"` and `retry: "no"` this very result was recorded before. |
| Tracked files, the recall note or the form changed | `STALE_INPUT`, `STALE_RECALL`, `STALE_FORM` | 5 | `hint` names the read and the field. |
| A Codex job works on the step | `SDK_BUSY` | 6 | Wait for the job or stop it. |
| The step waits for the user or for a session | `USER_INPUT_REQUIRED`, `SESSION_WORK_REQUIRED` | 4 | `retry` is `no`. |
| The request may have arrived, and no answer came | `CONNECTION_LOST`, `REQUEST_TIMEOUT`, `RESPONSE_INVALID` | 7 | Run `next` before repeating a write. |
| Any other refusal, such as a missing evidence file | its code, or `TOOL_ERROR` | 4 | `writeOutcome` is `unknown`: the result can be recorded before the next step fails to start. Run `next` first. |

## Local media copy

```sh
reels prepare-media --list                      # projects and how many resources each has
reels prepare-media --list --project-id <id>    # one project's registered paths
reels prepare-media --project-id <id> --selection /absolute/selection.json --destination /absolute/new-directory
echo '["/absolute/clip.mov"]' | reels prepare-media --project-id <id> --selection - --destination /absolute/new-directory
```

This copies media already registered to a content project into a new folder and writes `receipt.json`. It reads the app's saved data directly, so the app does not need to be running, and it does not write to the app's store. `--list` is read-only and also works without the app. `--list` shows a registered folder as the folder itself. The folder cannot be selected: put the paths of the files inside it in `--selection`. Selected files must be media: `.mov`, `.mp4`, `.m4v`, `.jpg`, `.jpeg`, `.png`, `.heic`, `.webp`, `.m4a`, `.mp3`, `.wav`, `.zip`.

`--selection` is the path of a JSON file holding an array of absolute paths, or `-` to read that array from stdin. Inline JSON is not accepted. The destination must be a new folder given as a normalized absolute path, without a trailing slash. Its parent must exist and must not be a symlink; on macOS `/tmp` is one, so use `/private/tmp`. See [handing media to a local editor](local-editor-handoff.md) for the checks it performs.

Anything refused before the destination folder exists is `INVALID_INPUT` (exit 2, `not_applied`): an unknown project, an unregistered or empty selection, colliding names, a destination that already exists. When specific files are refused, the message starts with the first path, `issues` has one `{path, message}` per refused file and `next` lists the project's registered paths. Only a failure after the destination exists is `PREPARE_FAILED` (exit 11, `unknown`), and the folder may be incomplete.

If `dashboard.json` is damaged, unreadable or from a newer app, every form of the command reports `STORE_UNREADABLE` (exit 11, `retry: "no"`, `not_applied`, or `none` with `--list`). The message gives the file and the cause. Changing the input does not help; for a newer app, update the CLI.

## Working copies

```sh
reels work-copy --project-id sample --destination /absolute/evidence/work
reels work-copy --file /absolute/photo.JPG --file /absolute/movie.MOV --destination /absolute/another-work
```

Run once after gathering the originals and before analysis. Choose a dashboard ID from `reels prepare-media --list` for all its registered `footage` files, or repeat `--file` for local files without a card. The app can be closed. The command never writes the dashboard, registers a second card, scans folders or uploads anything.

Use normalized absolute paths and a new destination whose parent exists and resolves without symlinks. JPG, JPEG, PNG, MOV, MP4 and M4V keep their original filenames, including case. Unsupported files, missing inputs, duplicate names (including case or Unicode normalization differences) and existing destinations are rejected before processing.

- Photos keep their aspect ratio and fit within 1920 pixels on the longer side. Resizing applies orientation and removes EXIF, including GPS.
- Video fits within 1920×1080 or 1080×1920 and keeps the full timeline. Rates above 30 fps drop to 30. Transcoding produces H.264 and retains the first audio track as AAC when present. HLG and PQ video become SDR BT.709, even at smaller sizes. VideoToolbox handles decoding, rotation, scaling, color conversion and encoding. If unavailable or output verification fails, the CPU path uses libx264 and, for HDR, zscale and Hable tone mapping.
- Smaller photos and in-range SDR video are byte-for-byte copies, **including any private metadata**. Check metadata before sharing. Keep the receipt private because it contains absolute paths.

The packaged CLI uses the editor runtime. In a checkout, run `npm run build:editor` and `npm run build:desktop` or supply absolute `REELS_PREVIEW_FFMPEG` and `REELS_PREVIEW_FFPROBE` paths for the media tools. Missing tools yield `MEDIA_TOOLS_MISSING` (exit 11).

On success, stdout `data` includes `receiptPath` and the fields of `receipt.json`. Each entry lists `source`, `path`, `original` and `work` (display dimensions, fps, durationSeconds, bytes, codec, transfer and audio presence), `accel` (`videotoolbox`, `cpu` or `copy`), `hdrToSDR`, elapsed milliseconds and any fallback reason. Photo fps and duration are null. Totals cover successful entries. A file conversion failure leaves other files available, records `issues` in the receipt and returns `PREPARE_FAILED` (exit 11). Inspect the folder after any interruption or failure and use a new destination for retries.

## Limits

- One app call lasts at most 180 seconds, the socket's limit. A slow `reels_import_video` can outlive it: the app keeps working and the CLI exits 7.
- A preview also returns `EDITOR_BUSY` while the UI has unsaved changes to that project.
- Render jobs live in app memory. After an app restart they are gone and `get-render-job` reports `RENDER_JOB_NOT_FOUND`.
- A `--timeout` shorter than `reels_form_wait`'s `timeoutMs` produces a false timeout. Keep `--timeout` longer.
- For `upsert-content`, `merge-projects` and `link-project-edit`, `--expected-updated-at` is the dashboard revision, not a project's `updatedAt`, even though `link-project-edit` also takes `--project-id`. Read it from `.data.dashboard.updatedAt` of `reels list-projects --view summary`, which also works for an entry that does not exist yet, or from the top-level `.data.updatedAt` of `reels get-content`. `.data.project` has no `updatedAt`.
- The running app must be at least as new as the CLI. Otherwise a new tool returns the app's `UNKNOWN_TOOL`, and some errors lose their code and fall back to exit 4. A flag the app does not know yet, such as `--view`, is refused with a `hint` to rebuild and restart the app.
- The packaged app ships the CLI bundle and installs the `~/.local/bin/reels` launcher on launch ([Installed with the app](#installed-with-the-app)). The Dev build and a source checkout do not: there, build `dist-cli/reels.mjs` and run it as in [Setup](#setup).

## Validation

```sh
npm run typecheck
npm run check:architecture
node --import tsx --test tests/unit/reels-cli.test.ts tests/unit/agent.test.ts
npm run build:desktop
npm run test:cli
```

`tests/unit/reels-cli.test.ts` drives the CLI against a real private socket under a temporary profile, mostly with a fake dispatch and once with the real `createAgentDispatch` over stub ports, and compares every schema with a real stdio MCP server. The same file checks `reels doctor` against a temporary `HOME` and `PATH`, and parses the generated completion scripts with `bash -n` and `zsh -n` (`fish -n` where installed) and runs the bash function. `npm run test:cli` copies the built bundle to a temporary folder with no `node_modules` and runs the copy, including `reels doctor` and the embedded `reels help agent`; run `npm run build:desktop` (or `npm run build`) first so the bundle carries the current [agent guide](#agent-guide). Neither touches a running app.

`tests/fixtures/cli-surface.json` records what the CLI shows: every help page, the `reels tools` entries with their flags, completion words, the answers to a list of mistyped calls, and each tool's `next`, `retry` and `writeOutcome` after a stale revision, a timeout and a missing id. `tests/unit/cli-surface.test.ts` fails when any of it changes. When the change is meant, run `npm run cli:surface` and review the diff of that file; never edit it by hand. `tests/unit/cli-contract.test.ts` pins the fields, names and stdin input that programs outside this repository read; those are only added to.

## Instagram one-shot headless collection

`reels collect-instagram-insights --source manual|scheduled` waits for one collection into the same private profile without a running app. The default source is `manual`; every collection gets its own UUID and timestamps. It never retries. Success prints only collection metadata; authentication, permission, rate limit and network failures exit 4 with a redacted cause; a profile lock conflict exits 6. `refresh-instagram-insights` remains the app's asynchronous manual tool. See [Instagram storage, locking, token status and Codex scheduling status](instagram-insights.md#앱-없이-1회-수집--2026-11-14).

The collection command refuses `REELS_DEMO=1`. Failures before snapshot persistence (including authentication) report `not_applied`; persistence failures report `unknown`, or `applied` after the history commit, with `next`/`hint` to inspect the same profile in the app. Busy reports `retry: wait` without automatically waiting. `INSTAGRAM_AUTH` explicitly asks the user to request Instagram read-token renewal from Codex through the existing private token file/account connection; never pass credentials in chat or CLI arguments.

## Briefing web draft

`reels briefing-draft put` uploads the draft of one existing content card to the mobile briefing site, so the video plays inside the card's page (`data.url`, `<site>/?content=<id>`) without a download and without the Mac being on. A card holds one active draft; `put` replaces it. The command never creates a card and never makes another site, and it does not change who can open the site. The Worker side and the shared contract are in [mobile-briefing.md](mobile-briefing.md) and `packages/briefing/draft.ts`.

- **Files.** `--video` is required. A file that already is an H.264 (yuv420p or yuvj420p, SDR) MP4 within 540x960 or 960x540, with AAC or no audio and its index at the front, goes up as it is. Anything else goes up as a converted copy made with the bridge's preview preset (`h264-540-v1`, the editor runtime's FFmpeg; `REELS_PREVIEW_FFMPEG` and `REELS_PREVIEW_FFPROBE` override it). `--transcode always` converts in every case and `--transcode never` refuses instead of converting. Limits: video 32 MiB after conversion, `--cover` (JPEG, PNG, WebP) 2 MiB, `--copy-file` (UTF-8 text, sent byte for byte) 64 KiB. An empty copy file is no copy.
- **Revision.** `data.revision` is a SHA-256 over the video, cover and copy bytes; the site computes the same value from what it received. Before uploading, the command reads the site's active revision: the same revision answers `unchanged: true` and uploads nothing, another one is replaced with `If-Match` (`data.replaced` names it). FFmpeg does not write the same bytes twice, so the converted copy of a source file is kept under `~/Library/Caches/Reels Dashboard/briefing-draft` (`REELS_DRAFT_CACHE`; the six newest stay) and the same source gives the same revision on this Mac.
- **Verification.** After the upload the command reads the draft back and compares revision, video size, cover and copy (`verified: "manifest"`). `--verify-download` also downloads the video and cover and compares their hashes (`"download"`); it doubles the traffic, so use it when checking a path, not every time.
- **Card link.** With the app open, the video, cover and `--document` are added to the card's resources (roles `draft`, `cover`, `document`) when they are not linked yet, through `get-content` and `upsert-content` with the dashboard revision; a stale revision is read again once. `data.link.state` is `linked`, `already`, `skipped` (`--no-link`), `offline` (app closed) or `failed` (`data.link.code`). The upload result stands whatever the link did; run `put` again with the app open to link later.
- **Credential.** The site address and key are the bridge's own Keychain entry, read through the bridge's helper; the bridge LaunchAgent names the account. Nothing is taken from arguments and nothing is printed. `REELS_BRIDGE_URL` with `REELS_BRIDGE_KEY_FILE` (0600) replace it in tests.
- **`--dry-run`** checks the files (converting if needed), reads the site and the card and prints the plan (`link.state: "would_link"`), with no upload and no link.

| Code | Exit | Meaning |
| --- | --- | --- |
| `UNKNOWN_CONTENT` | 4 | No such card in the dashboard, or not yet in the site's latest snapshot (a new card arrives with the next sync). Nothing was uploaded. |
| `TOO_LARGE`, `UNSUPPORTED_MEDIA`, `FILE_UNREADABLE` | 2 | A file is over its limit, of the wrong kind or unreadable; `detail` names `video`, `cover` or `copy`. |
| `MEDIA_TOOLS_MISSING`, `TRANSCODE_FAILED`, `CREDENTIAL_UNAVAILABLE` | 11 | FFmpeg, or the bridge credential, is not available on this Mac. Nothing was uploaded. |
| `REVISION_MISMATCH` | 5 | The draft changed on the site while this one was prepared. Check `status`, then run `put` again. |
| `DRAFTS_UNSUPPORTED`, `SITE_AUTH`, `SITE_UNREACHABLE`, `SITE_ERROR` | 4 | The deployed site predates drafts, refused the key, or could not be reached. |
| `UPLOAD_UNCERTAIN` | 7 | The upload was cut off. `status` shows what the site holds; repeating `put` is safe. |
| `REVISION_UNEXPECTED`, `VERIFY_FAILED` | 4 | The site holds a draft that does not match the files sent (`writeOutcome: applied`). |

## Built-in schedules

`reels get-schedules`, `reels set-schedule --input '<json>'`, `reels run-schedule-now --id <id>` and `reels get-schedule-runs [--id <id>]` (group `scheduler`) read and change the desktop app's built-in schedules. They need the running app (`APP_OFFLINE` otherwise). There is no daily limit: each manual run request queues a run, and one requested while the schedule runs ends `skipped/already-running`. Pause with `reels set-schedule --id <id> --no-enabled` and resume with `--enabled`. Contract, catch-up rules and verdicts: [docs/scheduler.md](scheduler.md).

## Find a video by date and length

`reels photos-find --date 2026-01-15 --min-duration 90 --max-duration 150` finds videos around two minutes long. Optional `--filename` filters names; `--media-kind photo` finds photos without duration filters. Uses metadata only and replaces the current date index. Results include the identities for inspection and explicit import. See [Photos finder](photos-find.md).

## Download selected iCloud Drive footage

The `delivery` group includes four commands for shared Drive originals. This example uses synthetic paths. Pass the full file list when only particular clips are wanted.

```sh
node dist-cli/reels.mjs start-icloud-download --input '{"paths":["/Users/example/Library/Mobile Documents/com~apple~CloudDocs/Shared/a.mov","/Users/example/Library/Mobile Documents/com~apple~CloudDocs/Shared/b.mov"],"localCopy":{}}'
node dist-cli/reels.mjs get-icloud-download-job --job-id "$JOB_ID" --wait
node dist-cli/reels.mjs cancel-icloud-download --job-id "$JOB_ID"
node dist-cli/reels.mjs get-app-state
node dist-cli/reels.mjs cleanup-icloud-download-copy --copy-id "$COPY_ID"
```

The first command returns after path and disk checks. The second waits for the end of the job; without `--wait` it reads the per-file status now. `start-icloud-download --wait` does both in one call. Cancel only to stop pending work. For analysis, use the file's copyPath after the copy completes. For one selected folder the copy contains its contents directly. A default destination includes a selection hash to distinguish same-name inputs. An explicit `localCopy.directory` accepts a trailing slash and must be separate from other managed folders. A reused file reports its full size in `copiedBytes`.

Find registered copy IDs in `.data.icloudDownloads.copies`. For `JOB_NOT_FOUND` or `COPY_NOT_FOUND`, run `reels get-app-state` to discover current IDs. Cleanup retires the registration of a manually removed folder and reports `alreadyRemoved`. [Download contract](mcp-usage.md#download-shared-icloud-drive-footage)

## Local analytics warehouse

`reels warehouse <sync|status|schema|query|search|ingest-ref|log-decision|log-failure|lookup-failure>` works without the app or MCP.
Its output is JSON already; `--json` is taken and changes nothing.
Use `status` to check freshness, `schema --plain` for the AGENTS data map, then bounded
`search`/`query`. `ingest-ref` durably journals validated reference JSON, `log-decision` and `log-failure` journal agent
events, and `lookup-failure --message TEXT` reads recorded failures. See
[warehouse commands, schema and recovery](warehouse.md) and `reels help agent warehouse`.


### Warehouse coverage and detail controls

Before analysis, inspect `status.coverage.limits`: configured-source token attribution, per-platform publication/metric counts and benchmark comparability are computed at read time. Limits are `tokens_mostly_unattributed:<provider>` (>=50%), `no_metrics:<platform>`, `benchmark_no_comparable`, `partial_usage_present`, and `rebuild_recommended` for missing/old `semantics_revision`. Sync writes revision 2 without a schema change. `unattributed_pct` is null when total tokens are zero; `warnings` and content-mapping `unmatched` retain their existing meanings. Claude/Codex parent folders support 12-level recursive collection, which can increase unattributed usage.

Search defaults to identity, snippet, rank and source/entity locator fields. Add `--include metadata,metrics,cost` in any combination; cost is returned once per project in top-level `projects[project_id]`. Unknown includes exit 2. Zero hits include `scopeDocCount` for the same filters without text conditions. Remove `--include` or reduce `--limit` for an oversized response. Channels are `reels|blog|naver-clip|youtube|card-news|project|agent` (stored `clip` also accepted); entity types are `owned_project|owned_reel|owned_blog|owned_clip|owned_youtube|owned_content|reference_reel|reference_blog|review_note|agent_run|agent_decision|agent_failure_sig|agent_failure_note`. `query --plain` is pretty JSON.

`schema --table NAME --plain` lists every column with type, unit, nullability and meaning; unfiltered `schema --plain` stays compact. Blog `photo_count` counts only images inside `se-image`, `se-imageStrip`, `se-imageGroup`, excluding maps/stickers/OG links; absent class information preserves seeds. `word_count` counts Unicode characters including whitespace. `turn_count` counts observed completed turns, not executions; usage totals require all four token components, so partial component sums may differ from totals. Catalog meanings and corrected photo counts require sync. Sync errors report `phase`; unexpected failures add allowlisted `detail` (constraint identifier, fs code, or error name), excluding source paths and bodies. See [warehouse interpretation contracts](warehouse.md#coverage-and-safe-interpretation).
