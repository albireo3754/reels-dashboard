# Reels Dashboard

A local-first production app for a one-person content studio. It finds footage in Apple Photos and local folders, edits vertical video and card-news reels, writes and publishes Naver blog manuscripts, and keeps every piece of work — idea, shots, draft, edit, publication — on one production board.

The desktop app is **Electron + React**. The owner-private mobile briefing in `apps/mobile-briefing` reuses the same production views and data contract from `packages/briefing`. Everything the UI does is also reachable by an agent.

![Synthetic demo of the shared dashboard](docs/images/dashboard-demo.png)

| To… | Start at |
| --- | --- |
| build and run it | [Run locally](#run-locally) |
| see what a screen does | [Screens](#screens) |
| drive it from an agent | [Agent surface](#agent-surface) |
| change the code | [Working in this repository](#working-in-this-repository) and [docs/agent-workflow.md](docs/agent-workflow.md) |

## Run locally

The packaged editor targets Apple Silicon and macOS 15+. A source build needs Swift 6, Node 22.16+ and the editor build dependencies; the packaged app ships its own editor engine and media runtime.

```sh
npm ci
npm run build:native
npm run build:editor
npm run build
npm start
```

- Local builds sign the PhotosIndex helper with **Developer ID Application** under the existing `dev.pray.PhotosIndex` identifier. The signer finds one unique valid identity or uses `PHOTOSINDEX_SIGNING_IDENTITY`; missing or ambiguous identities fail the build, and there is no ad-hoc fallback. See [native signing](docs/native-signing.md).
- Browser development: `npm run dev`, then open `http://127.0.0.1:4173/?demo=1` for explicitly synthetic data. The normal web mode reads `public/snapshot.json` and has no local Photos capabilities. See [Sites integration](docs/sites-integration.md).
- `npm run package:mac` writes `release/mac-arm64/Reels Dashboard.app` on Apple Silicon. The outer Electron package stays unsigned; its PhotosIndex helper uses Developer ID signing. This is a local build, not a notarized public distribution.

## Screens

| Screen | What it does | Guide |
| --- | --- | --- |
| **대시보드** | Cards for every production, what is being made now, this week's channel targets, topic candidates and today's work. | [weekly goals](docs/weekly-goals.md), [topic selection](docs/topic-selection.md) |
| **촬영 보관함** | PhotoKit helper: date indexing, GPS-radius and OCR search, coarse/fine capture groups, paged previews, explicit include/exclude decisions. | [photos find](docs/photos-find.md) |
| **영상 편집** | Timed captions, a place-guide bundle, cover frame and two-line hook, video/audio and PNG cover export. | [editor workflow](docs/editor-workflow.md) |
| **카드뉴스 릴스** | Photo/video cards with adjustable reading-time recommendations, card order, music controls, matching previews and vertical MP4 export. | [card news](docs/card-news.md) |
| **블로그** | Manuscript projects, references, URL extraction, restoration previews and the canonical Markdown editor. | [blog workspace](docs/blog-workspace.md) |
| **쇼츠** | Call recordings synced through Apple Notes, local transcription and the call-shorts batch pipeline's status. | [call shorts](pipelines/call-shorts/README.md) |
| **캘린더** | This/next week's posting goal, publications, imported Google Calendar events and Linear issue links. | [publication calendar](docs/publication-calendar.md) |
| **모니터링** | Collapsible panels show daily trends from the private warehouse side by side: blog views, reel and YouTube view gains, profile views, net follows, AI tokens. Read-only; the dashboard stays the place for work and agents. | [Monitoring](docs/monitoring.md) |
| **Instagram 인사이트** | Private reach/reaction/save/share history compared by weekday, 6-hour time slot and topic. | [Instagram insights](docs/instagram-insights.md) |
| **내보내기** | Reviewed, digest-bound copy and move plans from registered media. | [local content library](docs/local-content-library.md) |
| **실행 로그** | Progress, process exit, diagnostics and restart-preserved history for media operations the app started. | [execution logs](docs/execution-logs.md) |
| **설정** | Local connections, OpenAI and Claude API keys, terminal, mobile briefing sharing scope and weekly targets. | [workspace shell](docs/workspace-shell.md), [API keys](docs/api-credit.md#키-연결) |

## Production tracking

- A production card is one project. Saved video/card-news edits, linked resources and output versions belong to it; merging two cards takes a pre-merge backup and future exports follow the owning project. See [project model and schema](docs/production-projects.md).
- **API 크레딧** is one shared module for OpenAI and Claude official API credits: the sidebar shows the balance, a ring opens the console balance entry and per-feature spend, and each feature (meeting notes, episode transcription, suggestions, neighbor grading) reserves against it with a 10% reserve. See [API credit](docs/api-credit.md).
- **이번 주 목표** counts publications and reservations against per-channel week targets (blog, clip, reels, shorts) and shows the next two weeks' queue. Week start day and targets are settings, KST is the date boundary, and agents read the same numbers with `reels get-weekly-goals`. The app never schedules or publishes from this screen. See [weekly goals](docs/weekly-goals.md).
- **소재 선정** stores up to eight topic candidates per project — a hook family borrowed from an observed success plus a source of ours, cover hooks, caption head, hypothesis, effort and readiness. The same candidates appear on the mobile site. See [topic selection](docs/topic-selection.md).
- Providers own edits: Google Calendar and Linear arrive as bounded, read-only import snapshots through connected sessions, with no app OAuth, polling or two-way sync. The model-free Linear reader can renew its private copy overnight, outside automatic work hours. See [calendar integration](docs/publication-calendar.md) and [autopilot](docs/autopilot.md#linear-자동-갱신-모델-호출-0).
- `reels report` writes the current state as one shareable HTML file (mode 0600) and one JSON line, so a person and another agent session talk about the same numbers. It works with the app closed. See [status report](docs/status-report.md).
- **퇴근 후 autopilot** prepares work from the Linear/Dashboard queue during the day and leaves one item to look at after work. It never writes to Linear or another service and never publishes, uploads or pushes. Three review slots cap admission, reservations are atomic (pid-checked locks, no time-based takeover), and a depleted model quota pauses it. See [autopilot](docs/autopilot.md).
- The desktop **scheduler** runs a small in-app croner-based executor that hands one job to the Aside browser agent at a set time and judges the result against app records. It is built around "how is a missed occurrence handled", not around being awake at the exact minute: one run per occurrence, one aside run app-wide, a daily cap, and only the most recent missed occurrence is caught up. See [scheduler](docs/scheduler.md).
- The owner-private **mobile briefing** puts the same board on a phone. The PWA is served from this Mac over Tailscale (`npm run build:site`, then `npm --prefix apps/mobile-briefing run tailnet`; the gateway listens on `127.0.0.1:4330`), while the Sites + D1 deployment stays as the last synced snapshot for when the Mac is off. The bridge (`scripts/mobile-briefing/bridge.mjs`) syncs metadata every minute as a LaunchAgent, and free-text instructions from the phone reach a visible Paseo agent through `scripts/mobile-briefing/instructions.ts` and `instruction-runner/`; only verified results return. See [mobile briefing](docs/mobile-briefing.md).

## Media and editing

- Apple Photos functionality remains macOS-specific, and the native component does not depend on a separately installed PhotosIndex app.
- Photos originals stay untouched by default: indexing and inspection only read, video import copies into app storage, and export copies to iCloud. Verified iCloud move (source deletion) and interrupted-move recovery remain an explicit desktop choice, retaining PhotosIndex's integrity checks and recovery journals.
- The integrated editor selects a Photos or local video, edits timed captions and a place-guide bundle, chooses a cover frame and two-line hook, then exports video/audio and a PNG cover. Previews come from the real engine; originals play first (HDR originals stream as they are; an SDR playback copy is made only when an original cannot be played or is not downloaded from iCloud). See [original-first playback](docs/editor-workflow.md#원본-직접-재생--2026-11-12).
- A bundled TypeScript engine (`src/engine/render`, Skia canvas) with FFmpeg (`native/editor-engine` runtime) runs the editor; SDR exports and card-news videos use hardware `h264_videotoolbox`, with no silent CPU fallback. Hardware encoding, bundled licenses and the runtime contract are in [editor engine](docs/editor-engine.md).
- Five video/cover template cards sit beside playback with independent grouped position offsets and explicit cover sizing. Signed follow cards are preset **6 — 서명 있는 팔로우 마지막 장** with an editable message, CTA, account signature and darkness, and a standalone 1080×1920 PNG export.
- Reviewed UTF-8 SRT and plain WebVTT caption import, plus SRT export, use an attributed MIT parser adaptation from OpenCut Classic. See [adoption notes](docs/opencut-adoption.md).
- **부드러운 슬로우** interpolates frames on the GPU (optical flow) to 0.5/0.25/0.75×, and **무음 GIF 만들기** converts a clip to a looping, silent GIF of its full length by default. Both are MCP/CLI jobs and board buttons; neither registers the result as project material. See [slow motion](docs/slowmo.md) and [GIF conversion](docs/gif-convert.md).
- A linked `route-map-data.json` adds a **촬영 지도 · 동선 보기** view: offline SVG of saved roads/trails and capture pins, time-ordered list, video/photo filter and an uncertain-location toggle. No map API, tiles or live routing. See [capture map](docs/route-map.md).
- Desktop **전사·회의록** transcribes audio and writes meeting notes from the transcript, connected to the shared API credit. See [meeting notes](docs/meeting-notes.md).
- Project photo/frame metadata analysis supports a replaceable image analyzer, source timestamps, human corrections and search through the desktop/MCP. See [metadata analysis](docs/media-analysis.md).
- Travel/restaurant caption videos can use the [OpenCut template package](docs/opencut-templates.md): select footage and a linked blog manuscript, prepare a reusable cut/caption recipe, and register the editing package on the same Dashboard project. `npm run opencut:prepare -- /absolute/request.json` uses the running app's existing API; OpenCut performs timeline editing and export.
- `prepare-media` copies registered media to a local folder for an external editor, reusing the project/folder/symlink checks and never copying an unregistered file. See [local editor handoff](docs/local-editor-handoff.md).

## Blog studio

- **Canonical Markdown** is the source: YAML frontmatter plus Bundle components, with `blog-markup` v1 syntax and a `MarkupDoc` AST. Text stays inline, and existing browser editors keep their own storage. See [markup source](docs/blog-markup-source.md).
- The desktop opens an in-app, sandboxed editor window per project over an ephemeral `127.0.0.1` server. It shows the real photo/collage/paragraph layout, saves three-way with revision checks and backups, keeps private `<manuscript>.annotations.json` notes beside the source, and never writes legacy layer JSON. See [markup editor integration](docs/markup-editor-integration.md) and [canonical editor](docs/canonical-blog-editor.md).
- Stickers (greeting, tasty, recommend, closing) are placed against a photo or paragraph, reordered from a position list, and saved into the canonical file rather than the published text. See [stickers](docs/blog-stickers.md).
- Review bundles compare paragraph text hashes; an editor request is created only after a successful save, and an SDK, Claude Code workflow or Codex subagent can run the same bundle-review contract. See [content history and evals](docs/content-evals.md).
- **블로그 워크플로우** lets the writer speak notes over the draft and photos into a Markdown recall panel instead of filling a form. See [voice intake](docs/blog-voice-intake.md).
- **발행하기** offers immediate or scheduled publication in KST. The app saves the manuscript, passes its SHA-256 and project ID to a per-article Herdr task where Claude hands the existing Naver publishing procedure to Aside. Scheduled publications are later confirmed from the account's public RSS and PostView (title, author, URL, minute-level time, body lines) before `setPublication` records them; an optional webhook fires once. See [blog workspace](docs/blog-workspace.md).
- Comments left on other Naver blogs and the resulting visits are recorded privately so an agent can avoid duplicates; the app only records and never posts, likes or requests neighbors. See [blog comments](docs/blog-comments.md).
- **Blog neighbor outreach** is a Bun pipeline with its own SQLite schema: KakaoTalk room collection, candidate scoring, slot gates, a 7-day blacklist, comment→like→neighbor-request order with reload verification, a weekly neighbor sync, and an optional API-credit grading path. See [blog outreach](pipelines/blog-outreach-bun/README.md).
- Blog references can be extracted from a URL or a restoration folder, previewed with a table of contents, and browsed from the project. See [blog workspace references](docs/blog-workspace.md#레퍼런스-추출탐색).
- Photos and research come first, then one form collects the person's own experience and links it to the draft. See [experience intake](docs/experience-intake.md) and [photo-first drafting](docs/photo-first-drafting.md).

## Standalone pipelines and analytics

- [**Call shorts**](pipelines/call-shorts/README.md) (`pipelines/call-shorts`) watches an iCloud `inbox/`, normalizes audio, transcribes and diarizes locally, writes the plan and script (installed `claude`/`codex` CLI sessions by default, API optionally), draws hand-drawn-style cuts, and renders a 1080×1920 short with ASS captions, cover, SRT and upload metadata. It never uploads and stops for human review.
- [**Blog outreach**](pipelines/blog-outreach-bun/README.md) (`pipelines/blog-outreach-bun`) is the Bun + `bun:sqlite` replacement for the Python recorder and scheduled Aside runner. `npm run test:blog-outreach` runs its tests (CI has no Bun, so CI checks the Node-side CLI test and typecheck instead).
- [**Local analytics warehouse**](docs/warehouse.md) (`reels warehouse`) merges production metadata, lake observations, selected references and Claude/Codex usage into a private, reproducible SQLite database with catalogued views and bounded query/search. Sources open read-only and are never migrated. No app required.
- **Instagram insights** reads the owner account's reach, likes, comments, saves and shares from a read-only token file, manually, through the app's async refresh, or with `reels collect-instagram-insights` (waits for the save, never retries). Comparison is by KST weekday, 6-hour slot and topic; unprovided metrics stay empty, never zero. See [Instagram insights](docs/instagram-insights.md).
- **YouTube metrics** reads the connected channel's latest 50 uploads plus watched episodes through `youtube.readonly`; it is read-only, stores `collectedAt` per snapshot, and does not collect retention or average view time, which need the Analytics API. See [YouTube metrics](docs/youtube-metrics.md).

## Agent surface

- **MCP**: the running app serves tools over local streamable HTTP — `http://127.0.0.1:4319/mcp` for `reels_*` tools and `http://127.0.0.1:4319/workflow/mcp` for `reels_workflow_*` / `reels_form_*`. Tools run inside the app against the same services as the UI, so there is no second editor state. Closing the app closes the endpoint. See [MCP setup and tools](docs/mcp-usage.md).
- **`reels` CLI**: a thin client over the same tool definitions and private Unix socket; every MCP tool is reachable as `reels <tool-slug>`, so the two cannot drift. It prints one JSON document on stdout, documents exit codes and output-write uncertainty, saves preview images to files and can wait for render jobs. `reels tools --group <id>` lists the tools of one domain group (<!-- cli:groups -->`editor`, `render`, `content`, `photos`, `delivery`, `forms`, `analysis`, `blog`, `planning`, `edits`, `insights`, `transcription`, `scheduler`<!-- /cli -->). Build with `npm run build:desktop`; see [CLI usage](docs/cli-usage.md).
- **Commands that work with the app closed**: <!-- cli:offline -->`prepare-media`, `work-copy`, `collect-instagram-insights`, `autopilot`, `blog-outreach`, `briefing-draft`, `report`, `store`, `warehouse`<!-- /cli -->. `reels status` and `reels doctor` report connection problems.
- **Agent guide**: `reels help agent` is the core every agent needs, and `reels help agent <topic>` covers <!-- cli:topics -->`analysis`, `autopilot`, `blog`, `blog-outreach`, `content`, `delivery`, `editing`, `edits`, `forms`, `insights`, `photos`, `scheduler`, `store`, `transcription`, `warehouse`, `workflow`<!-- /cli -->. Both are embedded in the installed CLI and mirrored in [skills/reels-cli](skills/reels-cli/SKILL.md). [Agent roles](docs/agent-roles.md) says which topics each kind of agent needs.
- **MCP and CLI boundaries**: revision and expected-updated-at checks stop two agents from overwriting each other, `*_BUSY` means work is in progress, and the Edits app takes a shared lease. Outward actions (publishing, uploading, sending, `run-schedule-now`) need the user's explicit request for that item.
- **YAML production workflows** define steps, skill/tool contracts, evidence and transitions; the current Codex session executes and resumes them through `reels workflow` or the workflow MCP (`context`, `submit`), and each card shows the run's `definition · step · waiting` line. The app has no run screen (removed 2026-12-16). See [DSL contract](docs/workflow-dsl.md), [production example](docs/workflow-examples/production.yaml) and [session skill](skills/reels-workflow/SKILL.md).
- **Headless editorial workflows** run on LangGraph with a local web server, CLI and independent MCP server; `npm run build:web` then `npm run start:server` runs it without the desktop app. See [workflow control and scope](docs/workflows.md).
- **Shared input forms**: dashboard runs and Codex sessions use the same versioned forms, answers and application results, shown on the input form page (`/?form=<id>`, the window `reels_open_input_form` opens). Sessions can create/open/wait/read forms through MCP or `npm run forms` without starting a workflow. See [shared input forms](docs/shared-input-forms.md).
- **Content evaluation history** keeps private revision evidence for repeatable imports and model/workflow comparisons; `npm run evals:demo` runs a synthetic comparison without a model. See [content evals](docs/content-evals.md).
- **AI observability** uses the official OpenTelemetry JS SDK and Codex's native OTLP log export. Job JSON in the local SQLite store stays authoritative; external export is opt-in. See [AI execution observability](docs/ai-observability.md).

## Architecture

The desktop app combines an Electron host, a shared React renderer and bundled macOS helpers. The migrated PhotosIndex native app is a source, not an installation prerequisite.

- **Layers by role, folders by domain**: `backend`, `engine`, `frontend`, `middleware` and `agent` sit on the shared contracts in `domain` and the helpers in `shared`; `desktop` assembles them. `npm run check:architecture` enforces the import directions, domain names, external packages and public APIs. `packages/briefing` may depend only on React and Zod, and the mobile site may not reach back into the desktop source. See [architecture](docs/architecture.md#layers) for the allowed imports and [where a new file goes](docs/agent-workflow.md#어디에-두나--2026-12-26).
- **Electron boundary**: an isolated renderer, a narrow preload API, granted-file access, IPC trust checks and helper lifecycle management. The renderer never gets credentials, tokens or absolute private paths it does not need.
- **Storage**: `node:sqlite` (`DatabaseSync`) for the shared `reels.sqlite`, the workflow's `runs.sqlite` and `checkpoints.sqlite`, `scheduler/scheduler.sqlite`, the blog-outreach `outreach.sqlite` and the `warehouse.sqlite`; JSON files for small private state. Cards, per-channel outputs, workflow runs, input forms and blog reference folders live in the one `reels.sqlite` (mode 0600) shared by the app, MCP, CLI, mobile bridge, autopilot and the workflow server. Revisions guard concurrent writes; once the file exists, `dashboard.json` is neither read nor written, and `reels store migrate --apply` performs the switch. See [unified store](docs/unified-store.md).
- **UI**: one design system of tokens and shared components, with the five rules in [design system](docs/design-system.md). Workflow reports use Slack-style message rows and safe Markdown rendering; search has full keyboard access, background workflow notifications and concurrent-review protection. A compact toolbar, one keymap (`src/shared/lib/keymap.ts`) and developer-mode inspection (`⇧⌘C`) turn a selected element plus comment into a reviewable Codex request. See [window layout](docs/workspace-shell.md) and [Workdesk adoption](docs/workdesk-adoption.md).
- **App identity**: a dedicated Dock icon and a macOS menu-bar icon with dashboard, app information and quit actions. See [app identity](docs/application-identity.md).
- **Desktop shell**: `npm start` labels an unpackaged build **Reels Dashboard Dev** (window and editor titles, About panel, tray menu, `DEV` Dock badge and toolbar chip). Only the displayed name changes; the app-data directory (or `REELS_USER_DATA`) and single-instance lock stay where they were.
- The **terminal** is opt-in (`REELS_DEV_MODE=1 npm start`, or 설정 → 터미널 사용 in any build) and connects the checkout to Codex and shell PTY sessions, local web preview, verification commands and the briefing site. Codex is the default; the provider boundary reserves Claude Code for later. See [development workspace](docs/development-workspace.md).
- **Edits automation** goes through the shared `edits` tool filter (`reels tools --group edits`) and a Swift AX helper (`native/editsax`) owned by the running Dashboard main. Native Edits MCP comes first; the AX group only fills demonstrated gaps, and real UI permission still needs runtime verification. See [Edits tools and limits](docs/edits-automation.md).

## Repository layout

| Path | Ownership |
| --- | --- |
| `src/backend/<domain>` | Use-case services, stores and integrations, one folder per domain (content, blog, publishing, planning and the rest). |
| `src/engine` | Editor renderer, GIF, slow motion, OpenCut, native helper clients, model and speech runners. |
| `src/frontend` | React app: `shell`, `screens`, `features`, the design system in `ui`, and `blog-frame` inside the manuscript iframe. |
| `src/middleware` | Incoming requests: the IPC contract and trust, agent socket and locks, workflow and blog HTTP servers. Also observability. |
| `src/agent` | What agents use: tool definitions, MCP server, `reels` CLI, workflow and form commands, batch tools, content evals. |
| `src/domain/<domain>` | Schemas, types and pure rules shared by all of the above. No IO. |
| `src/desktop` | Electron main and preload: windows, IPC registration, lifecycle, service creation. |
| `src/shared` | Helpers that know no domain: `lib` runs anywhere, `node` needs Node. |
| `apps/mobile-briefing` | Owner-private mobile site (Next.js on Cloudflare Workers + D1, Drizzle). |
| `packages/briefing` | Shared production overview, source board and topic board views plus their data contract. |
| `packages/instagram-insights`, `packages/icloud-object-sdk` | Standalone SDKs for private insight collection and S3-shaped read-only iCloud object access. |
| `native/photosindex` | Swift 6 PhotoKit helper: indexing, search, capture groups, previews. |
| `native/editor-engine` | Runtime of the editor engine: Swift hardware-encode and slow-motion tools, bundled FFmpeg. The renderer itself is `src/engine/render`. |
| `native/editsax` | Swift 6 AX helper for the Meta Edits app. |
| `pipelines/call-shorts`, `pipelines/blog-outreach-bun` | Independent Node/Bun batch pipelines with their own tests. |
| `scripts` | Build, packaging, signing, audit, verification, the mobile bridge and the Tailscale briefing host. |
| `skills` | Agent skills shipped with the repo (`reels-cli`, `reels-workflow`, `reels-project-tidy`, `reels-catch-up`). |
| `schemas`, `workflows`, `automation`, `tools` | JSON Schemas, YAML workflow examples, launchd/Claude automation and small local tools. |
| `tests` | `unit` (183 files), `web` (39 Playwright specs), `electron` (70), `workflow` (2, input form page), fixtures. |
| `docs` | Design records and operating contracts. |

## Verification

For a focused change, pass the affected unit test files directly, e.g. `npm test -- tests/unit/blog-external-review.test.ts`. With no arguments, `npm test` runs the full unit suite. Both modes run up to two test files at once; `REELS_TEST_WORKERS=1` suits a busy machine. Unit tests share compiled bytecode across workers and runs, and TypeScript caches repeat checks, both under `node_modules/.cache/`.

```sh
npm run check:architecture   # layers, domains and package boundaries
npm run typecheck            # tsc --noEmit + the Bun outreach pipeline
npm test                     # unit suite (tests/unit): no build needed, also runs in CI
npm run test:runtime         # tests that start the built editor runtime (needs npm run build:editor)
npm run verify:spec          # migrated PhotosIndex tests are byte-identical
npm run test:native          # Swift helper tests
npm run test:editor-engine   # the editor-engine file of test:runtime
npm run test:call-shorts     # call-shorts pipeline (+ real FFmpeg render when available)
npm run test:blog-outreach   # Bun outreach pipeline
npm run build
npx playwright install chromium
npm run test:web             # shared renderer in Chromium
npm run test:electron        # Electron with the real preload/main
npm run test:workflow-ui     # input form page
REELS_NATIVE_QA=1 npm run test:electron -- tests/electron/native.spec.ts
npm run audit:public         # worktree files (tracked and untracked) for private data
```

App checks run locally on a Mac before merging; there is no cloud macOS job. The `.githooks` pre-commit hook runs the public-source audit; pre-push runs it over the pushed history and then the unit suite. In CI, `unit` (`.github/workflows/unit.yml`, Linux, pull requests) runs `typecheck` and `npm test` on Node 22.16.0, the floor `package.json` promises (`.nvmrc` selects Node 22 locally, and the test script refuses an older Node). The unit suite assumes only an `ffmpeg` on `PATH` for its synthetic media. A test that needs a built runtime belongs in `tests/runtime`, where a missing runtime stops the run with one line; in `tests/unit` it fails that CI job. In CI, `mobile-briefing` (`.github/workflows/mobile-briefing.yml`, Linux, pull requests only) checks architecture, builds the site and runs its built, card-draft and preview checks. The call-shorts workflow tests only that pipeline, on pull requests and on pushes to `main`.

`npm run verify:spec` asserts the migrated PhotosIndex baseline is unchanged: **26 original test files and 75 test methods byte-identical**. The editor-phase record from 2026-10-27 (95 Swift tests, 13 TypeScript tests, 58 Chromium UI tests, 11 standalone editor-engine tests, 8 packaged desktop/editor checks and one live Photos-to-editor check) is kept in [the editor workflow](docs/editor-workflow.md), [editor web QA](docs/editor-web-qa.md) and [editor Electron QA](docs/editor-electron-qa.md). Live Photos work is only done with explicit user consent; no personal photo was moved or deleted by automated QA. See [verification](docs/verification.md), [web QA](docs/web-qa.md) and [Electron QA](docs/electron-qa.md) for coverage and limits.

## Working in this repository

- **Branches**: `develop` is the default branch and receives every change through a PR. `main` is the live build the owner runs; only a local Mac session merges `develop → main` and installs it, and remote sessions never push, merge or release to `main`. Worktrees, folder roles and the release flow are in [docs/agent-workflow.md](docs/agent-workflow.md), which is the one public copy of the rules.
- **Agent instruction files**: `CLAUDE.md` only imports [docs/agent-workflow.md](docs/agent-workflow.md), so Claude and Codex read the same rules. A repository-root `AGENTS.md` is the owner's private, untracked file — `/AGENTS.md` is in `.gitignore`, it has never been committed, and `npm run audit:public` rejects that path — so it holds local paths and workspace routing only, and no public rule may depend on it.
- **Before a commit or PR**: run `node scripts/audit-public.mjs --worktree`, and for history `node scripts/audit-public.mjs --history HEAD`. Tokens, Keychain values, personal paths and production data never go into instructions, commits or PRs.
- **Mac-only checks** (Photos, Keychain, LaunchAgents, signing, the real app and bridge) are not run from a remote or Linux session; the PR body records them as "Mac 검증 필요". Synthetic fixtures are not evidence of real Photos access.

## Documentation map

| Area | Start here |
| --- | --- |
| Branch, worktree and release flow | [agent-workflow](docs/agent-workflow.md) |
| Releasing the live app: local packaging by default, cloud packaging only on request | [release](docs/release.md) |
| App boundary and module contract | [architecture](docs/architecture.md), [agent interface](docs/agent-interface.md) |
| Agents: MCP, CLI, roles, workflows | [mcp-usage](docs/mcp-usage.md), [cli-usage](docs/cli-usage.md), [cli-rules](docs/cli-rules.md), [agent-roles](docs/agent-roles.md), [workflow-dsl](docs/workflow-dsl.md) |
| Projects, storage, planning | [production-projects](docs/production-projects.md), [unified-store](docs/unified-store.md), [weekly-goals](docs/weekly-goals.md), [publication-calendar](docs/publication-calendar.md) |
| Photos, editor, cards, media | [photos-find](docs/photos-find.md), [editor-workflow](docs/editor-workflow.md), [editor-engine](docs/editor-engine.md), [card-news](docs/card-news.md), [media-analysis](docs/media-analysis.md) |
| Blog writing and publishing | [blog-workspace](docs/blog-workspace.md), [markup-editor-integration](docs/markup-editor-integration.md), [blog-markup-source](docs/blog-markup-source.md), [blog-voice-intake](docs/blog-voice-intake.md) |
| Outreach, insights, warehouse | [blog-outreach](pipelines/blog-outreach-bun/README.md), [instagram-insights](docs/instagram-insights.md), [youtube-metrics](docs/youtube-metrics.md), [warehouse](docs/warehouse.md) |
| Mobile briefing | [mobile-briefing](docs/mobile-briefing.md), [sites-integration](docs/sites-integration.md), [route-map-sync](docs/route-map-sync.md) |
| Automation | [autopilot](docs/autopilot.md), [scheduler](docs/scheduler.md), [photos-sync](docs/photos-sync.md), [execution-logs](docs/execution-logs.md), [ai-observability](docs/ai-observability.md) |
| Migration and release history | [test specification](docs/photosindex-test-spec.md), [native migration](docs/native-migration.md), [acceptance matrix](docs/acceptance-matrix.md), [release audit](docs/release-audit.md), [privacy review](docs/privacy-review.md) |

## Boundaries

Public source contains no personal media, production snapshots, credentials or runtime databases, and the public-source audit enforces that on the worktree files and, in CI, on history. Credentials live in the macOS Keychain or owner-only files; tokens, account ids and private paths are never returned to the renderer, MCP, snapshots or the shared web build.

Pipelines stop rather than guess: call shorts does not upload or auto-approve, outreach never retries an uncertain comment, the warehouse never writes a source database, and autopilot never publishes, uploads or pushes. Blog publication is an explicit per-article user request.

## History and license

The app began as a migration of the PhotosIndex native app and still carries its migrated Swift code, tests and license notice. The original 26 test files and 75 test methods remain byte-identical as evidence of the migration, and later native tests were added beside them. Release records: [desktop production integration, 2026-10-31](docs/integration-release.md), [privacy review](docs/privacy-review.md), [release audit](docs/release-audit.md). Remaining work is tracked in [TASKS.md](TASKS.md).

MIT. The migrated PhotosIndex native code retains its original license and copyright notice, also included in the app package.
