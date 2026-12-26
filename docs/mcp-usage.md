# Reels Dashboard MCP

The running desktop app serves MCP over local streamable HTTP. Electron remains the owner of project files, Photos access and render jobs; tools run inside the app against the same services as the UI, so there is no MCP process and no second editor state. Closing the app closes the endpoint, and a client then shows "not connected". An agent never launches a second app instance.

Agents that work from a shell can use the [`reels` CLI](cli-usage.md), which calls the same tools over the app's private Unix socket.

## Endpoints

| URL | Tools |
| --- | --- |
| `http://127.0.0.1:4319/mcp` | The Reels tools (`reels_*`). |
| `http://127.0.0.1:4319/workflow/mcp` | The workflow and input-form tools (`reels_workflow_*`, `reels_form_*`). |

The port is `4319` by default. Set `REELS_MCP_PORT` in the app's environment to change it (`0` picks a free port, used by tests). The chosen URLs are also written to `agent/mcp.json` in the app's user-data folder. The server is stateless: every request is independent, so any number of clients can connect at once and none shares state with another. It binds `127.0.0.1` only, accepts only a loopback `Host` (DNS rebinding) and refuses any browser `Origin` that is not the server itself. Requests over 2 MB, replies over 64 MB and calls over 180 s fail the same way they did on the socket. If the port is taken (for example by a second app instance) the app logs `MCP HTTP endpoint unavailable` and keeps running with the socket only.

The workflow tools talk to the workflow server on `4318` (see [workflows](workflows.md#mcp)) through the app, so they keep working when that server is shared with another process.

## Setup

Build and open the desktop app (`npm ci && npm run build`, then `npm start`, or the packaged app). Build the native/editor runtimes using the README instructions if they are not already available. A previously packaged app needs rebuilding to include the HTTP endpoint.

Claude Code (`.mcp.json`):

```json
{
  "mcpServers": {
    "reels_dashboard": { "type": "http", "url": "http://127.0.0.1:4319/mcp" },
    "reels_workflows": { "type": "http", "url": "http://127.0.0.1:4319/workflow/mcp" }
  }
}
```

Codex (`config.toml`):

```toml
[mcp_servers.reels_dashboard]
url = "http://127.0.0.1:4319/mcp"
enabled = true
startup_timeout_sec = 20
tool_timeout_sec = 180

[mcp_servers.reels_workflows]
url = "http://127.0.0.1:4319/workflow/mcp"
enabled = true
```

Keep this personal config outside the public app repository. QA instances use their own `REELS_USER_DATA` and a different `REELS_MCP_PORT`; do not point a fixture/demo instance at production data. Load a new chat or reconnect MCP connections so the client discovers the newly registered server. A local server does not need OAuth login. With the app closed the client reports the server as not connected, which is intended.

## Concurrency

Several sessions can call tools at once. Reads run in parallel. A few write tools are queued first-in first-out because they contend for one app-wide resource (the wait counts against the 180 s limit):

| Lock | Tools | Why |
| --- | --- | --- |
| `editor` | `reels_import_video`, `reels_update_project`, `reels_set_cover_source`, `reels_start_render`, `reels_open_project`, `reels_cancel_render`, `reels_merge_projects`, `reels_link_project_edit`, `reels_import_photos_bundle` | The editor service runs one project operation at a time and answers `EDITOR_BUSY` otherwise; these tools also load a project, compare `updatedAt` and then save. Queuing gives the loser a real `STALE_PROJECT`, not a misleading `EDITOR_BUSY`. |
| `analysis` | `reels_start_analysis`, `reels_run_analysis_selection` | One analysis run owns the provider and its lock file. |
| `photos-index` | `reels_photos_index` | One shared native Photos index. |

Not locked on purpose: tools protected by an `updatedAt` revision in an atomic store (content, outbound, delivery, planning, clip bundles), the fail-fast guards the caller should see (`EDITS_BUSY` for `reels_edits_*`, `BLOG_EXTRACT_BUSY`, `ANALYSIS_BUSY` between runs), whole-value writes (`reels_set_cover_preferences`) and every read.

## Editing flow

1. `reels_get_app_state` shows the active saved project, current playback time, unsaved UI flag, active render jobs, slow-motion jobs, iCloud downloads and deliveries.
2. `reels_list_projects` and `reels_get_project` read saved state. Pass `view: "summary"` to the list unless you need every stored field: it has each card's `state`, the dashboard revision and the latest editing projects in under 30,000 characters, and `query` finds a card or an editing project by a part of its title or id. The default is still `view: "full"`. [Both shapes](cli-usage.md#cards-and-editing-projects-in-one-list). Inspect `instagramReels` of the full list for cached Reels including posts with no matching card. `reels_open_project` opens a project in the editor when no unsaved changes would be lost.
3. `reels_import_video` creates an edit from an explicit absolute source path. Optional `reuse: {projectId, expectedUpdatedAt}` copies an existing project's settings to the new source. It never replaces the source file or the old project.
4. `reels_update_project` accepts a partial `patch` with independent `place`, `captions` and `cover` fields. Use the latest returned `updatedAt` for `expectedUpdatedAt`. Caption `items` is an explicit full-list replacement. `cover.hookSize: null` restores template sizing. `cover.crop` (frame ratios `x`/`y`/`width`/`height`, minimum side 0.1) and `cover.adjust` (brightness/contrast ±50 %, saturation −100…100 %) are stored on the project; `null` removes them and returns the cover to the untouched frame.
5. `reels_set_cover_source` attaches a separate cover original — a MOV/MP4 video or a PNG/JPG/WebP still — or detaches it with `remove: true` (exactly one of `sourcePath`/`remove`). The editing source, its file and all other settings stay as they are; `cover.sourceMode` switches to `separate` and a still image resets `cover.time` to 0. The cover original is only read, never copied or overwritten, and a changed file is reported instead of silently used. Use the returned `coverSource` (`kind`, `name`, `duration`, `url`) to describe it.
5. `reels_preview_frame` returns real PNG image content and the engine's resolved style manifest. Video previews require `time`; cover previews use `settings.cover.time`. For tool transport, images are reduced to at most 1280 pixels on the long edge. `displaySize` reports the returned image size; manifest coordinates refer to the full-resolution engine output.
6. `reels_start_render` accepts `video`, `cover`, or `both` and an absolute new output path (`.mov`/`.mp4` for video or both, `.png` for cover). `both` creates a neighboring `_cover.png`. Existing outputs and manifests are never overwritten.
7. Poll `reels_get_render_job` until `completed`, `failed` or `cancelled`. Completed jobs include output and manifest paths. `reels_cancel_render` waits for subprocess cleanup. Disconnecting the MCP client does not cancel the app-owned job.

Typical partial patch:

```json
{
  "projectId": "the UUID returned by get_project",
  "expectedUpdatedAt": "the updatedAt returned by get_project",
  "patch": {
    "place": { "x": 0.5, "y": 0.24 },
    "cover": { "time": 7.25 }
  }
}
```

This moves the place-guide group and selects a cover frame, preserving caption text/timing and the cover hook. Providing placement coordinates chooses manual placement unless `useDefaultPosition` explicitly says otherwise. It does not translate already-baked source text or apply color grading.

`reels_list_templates` describes the supported cover and place-guide choices. Actual output manifests, not template names alone, establish what was rendered.

## Existing content and local footage

`reels_list_local_media`, `reels_get_content` and `reels_upsert_content` connect existing capture folders, completed videos/covers and canonical content documents to the production dashboard without editing imports or proxy generation. Read the current dashboard revision before writing. See [local content workflow](local-content-library.md) for stable IDs, full resource-list replacement, private fields and availability checks.

## Per-channel publication state — 2026-11-12

One project can be posted on Instagram, Naver Clip and the blog on different days. `reels_set_publication` records one channel at a time:

```json
{"projectId":"content:example","expectedUpdatedAt":"<dashboard updatedAt>","channel":"naver-clip","status":"published","url":"https://…","publishedAt":"2026-11-06"}
```

- `channel`: `instagram`, `naver-clip` or `blog`. `status`: `planned`, `draft` (saved on the channel but not public, e.g. a Naver blog 임시저장), `published`, or `none` to drop the channel. `url` is optional; `publishedAt` is allowed only with `published`. A draft never completes the entry.
- Nothing else on the entry changes, so no full `reels_upsert_content` is needed. `reels_upsert_content` keeps the stored channels when `publications` is omitted and replaces them when it is passed.
- When every targeted channel is `published`, the entry's `stage` becomes `published` and is never moved back. Register the channels still to come as `planned` first; otherwise a single live channel completes the entry.
- This is a record. It does not post, upload or check the link. Confirm the live post and its date before recording `published`.

CLI: `reels set-publication` with the same fields.

## Photos and limits

**Photos originals stay untouched by default.** The default way to bring one visit's Photos material to the dashboard is `reels_import_photos_bundle`: it copies every photo and video of a current group (or the listed `assetIds`) into app storage and attaches them to one existing content card. `reels_import_photos_video` remains for a single video that should get its own edit card. Both leave the Photos item, its albums and metadata unchanged. No `reels_photos_*` tool changes the Photos library: the searches, groups and inspection only read, while `reels_photos_find`, `reels_photos_index` and the `reels_photos_catalog_select`/`_verify` tools write only app state (an index run or the saved list). Deleting originals (the desktop "검증 후 이동" plan) happens only when the user explicitly chooses it in the desktop UI and confirms the native dialog; agents never select it on their own, and "정리해줘"/"organize" is not a request to delete.

`reels_photos_status`, `reels_photos_index`, `reels_photos_groups`, `reels_photos_group` and `reels_photos_inspect` use the app's validated native boundary, and the `reels_photos_catalog*` tools read the saved multi-date list described below. Inspection creates a bounded evidence page. `reels_import_photos_video` takes a group/index-run/asset selection and uses the same checked materialization as the UI. Existing macOS Photos permission is required; grant it through the app. Re-index after a native-helper restart rather than treating old index-run IDs as persistent project IDs.

### Saved capture lists across dates (#6)

The native Photos index holds one date at a time and is gone after the helper or app restarts. The app profile keeps `photos-catalog.json` (mode 0600, written atomically) with the capture dates indexed through this app, their groups and asset IDs, the included/excluded choice per asset, and the edit project made from an asset. Assets are identified by the PhotoKit local identifier, which stays the same across re-indexing; an index-run ID only says which run a saved list came from and is never treated as a persistent project ID. No photo or video is copied by this file.

- Recorded automatically from the normal Photos calls: `reels_photos_index` marks the run as pending, `reels_photos_groups` writes the day's groups and assets (and compares them with the previous saved list), `reels_photos_group` and `reels_photos_inspect` add asset metadata, and an import (bundle or single video) links the new edit project to its asset. The desktop library screen records the same way, so the UI and MCP read one state.
- `reels_photos_catalog` reads the saved days (newest first: counts of assets, included/excluded/undecided, missing and linked edits, last comparison). With `localDate` it returns that day, and `includeAssets` adds per-asset review state and availability.
- `reels_photos_catalog_select` records included/excluded/undecided for assets of one saved date. IDs the saved list does not know come back as `unknownAssetIds`. Nothing is exported, moved or deleted, and Photos metadata is not changed.
- `reels_photos_catalog_verify` compares a saved date with Photos now. It re-indexes that date only when it is not the current in-memory index (that replaces the current date index, as `reels_photos_find` does) and returns the new run plus `verification`: `added`/`missing` counts and IDs, `indexRunChanged`, `permissionChanged`, `missingReason` (`deleted`, `permission-limited`, `unknown`) and `reviewedMissingAssetIds` (assets that had a decision and disappeared). A limited Photos permission is reported as `permission-limited` rather than deletion.
- Missing assets are not removed from the saved list: their review state stays, so a re-appearing asset keeps it and a decision is never silently lost.
- Before `export.plan`/`move.plan`, the app checks the plan's decision against the saved list: a decision whose index run is not the saved one fails with `PHOTOS_CATALOG_STALE`, and one that names an asset currently missing fails with `PHOTOS_ASSET_MISSING`. Groups that were never saved are left to the native validation.
- Bounds: the 60 most recently indexed dates, 200 groups and 5000 assets per date. An unreadable file is moved aside as `photos-catalog.unreadable-<time>.json` and reported in `overview.warning` rather than being overwritten.

### Daily Photos sync reports

`reels_get_photos_sync {limit?}` (CLI `reels get-photos-sync`) reads the reports of the daily sync, newest first. The sync copies recent photos and videos into app storage without touching the current date index, cards or edit projects, and the bundle import reuses its copies. Counts are absent when Photos could not be read (`permission-required`); that is unknown, not zero. Turn it on with `reels_set_schedule` and `action.kind: "photos-sync"`. See [Photos sync](photos-sync.md).

### Photos bundle import (default for blog and reels material)

Input: `projectId` (existing content card, e.g. `content:example`), `groupId`, `indexRunId`, optional `assetIds` (subset of the group). Flow: `reels_photos_index` → `reels_photos_groups`/`reels_photos_group` (pick the visit's group, check `mediaKind`) → `reels_import_photos_bundle`.

- Videos become edit projects linked to the card through `production.edits`. No card per video is created, so `reels_merge_projects` is not needed afterwards.
- Photos become `footage` resources on the card. A Live Photo also copies its original motion video, registered as a second `footage` resource labelled `… (Live Photo 영상)`.
- The card's stage, next action and other resources are not changed.
- Idempotent: a ledger (`photos-imports.json` in the app profile) keyed by the stable public asset ID reuses earlier copies, including videos imported by `reels_import_photos_video`. Each copy is recorded before its edit project is made, so a failed edit is retried from the kept copy. A copy whose file is gone is copied again and replaces the old footage (and its edit, unless that edit has recorded outputs) on the same card.
- Output: `items[]` with `assetId`, `mediaKind`, `status` (`imported`, `already-imported`, `linked-elsewhere`, `failed`), `path`, `pairedVideoPath`, `editId`, `ownerId`, `error`; `counts` (per status plus `photos`, `videos`, `livePhotos`); `dashboardUpdatedAt`.
- `linked-elsewhere`: the video's edit already belongs to another card (`ownerId`). Nothing is copied or created; it stays there. Merge the cards if that was a mistake.
- A missing card or an asset outside the group fails before anything is copied. One asset's failure (for example an iCloud download) is reported per item and the rest still attach; repeat the call to finish.
- One call is limited to 180 seconds. A large group or iCloud download can outlast it; the import keeps running in the app, and the same call repeated later returns the result without copying again. Split very large groups with `assetIds`. A card holds at most 500 resources; the import checks this before copying (one resource per new asset; a Live Photo adds a second).

The MCP does not expose arbitrary shell/IPC calls, Photos deletion or move execution, or social publication. Explicit iCloud copy/status operations are described below. Content documents remain authoritative for prose. Color grading, independent description-font controls, and multi-clip timeline editing are outside the current engine's interface.

Project edits persist across restart. Render job records are in-memory for the current app instance; normal app quit is blocked during active work. Do not claim crash recovery of jobs. Separately, the shared media services persist bounded process execution logs, visible in the desktop **실행 로그** screen; unfinished observations become interrupted on restart, without claiming the OS process has exited. See [execution logs](execution-logs.md). `STALE_PROJECT` means re-read and compare; `EDITOR_BUSY` means preserve unsaved UI work. After a timeout or lost connection, inspect state before retrying a mutation. `APP_OFFLINE` means the request never reached the app; `CONNECTION_LOST` means the connection dropped after the request was sent, so the write may or may not have been applied.

The socket directory is private, connection metadata is mode 0600, and requests require the current random token. Both MCP and app boundaries validate input. No credentials or socket tokens are stored in the repository.

## Download shared iCloud Drive footage

`reels_start_icloud_download` takes 1–100 explicit absolute `paths`. Pass individual files to select only those items. A folder selects its immediate regular files, with `recursive: true` extending the selection into subfolders. Directory traversal skips hidden children and packages. The CloudDocs root, other containers, overlapping selections and symlinks are refused. A selection is limited to 1,000 files.

The app checks local capacity before requesting any downloads. The estimate includes missing source bytes, new analysis-copy bytes (including copies of already local files), and a 5 GiB reserve. The returned `disk` entries show download and copy bytes per volume, macOS capacity for important usage, and statfs available bytes. A volume with no writes has zero required bytes. When two writing volumes might share space, both are checked against the combined cost. Insufficient capacity returns `INSUFFICIENT_SPACE` with the required, available and missing byte counts. A repeated active request returns the same job ID. Another selection returns `DOWNLOAD_BUSY` with the active ID.

| Action | Input | Result |
| --- | --- | --- |
| `reels_start_icloud_download` | `{paths, recursive?, localCopy?: {directory?}}` | `jobId, state, reused, disk` after successful preflight |
| `reels_get_icloud_download_job` | `{jobId, offset?, limit?}` | Snapshot with totals, per-file hydration, resident/copy bytes, currency, source/copy paths, errors and nextOffset. Page size defaults to 50, maximum 100. |
| `reels_cancel_icloud_download` | `{jobId}` | Stops further requests, polling and copy work. macOS can finish a request it already received. |
| `reels_cleanup_icloud_download_copy` | `{copyId}` | Removes verified local files in the app-created folder and returns file and byte counts. Changed or unexpected entries block cleanup. |

Poll until `succeeded`, `partial`, `failed` or `cancelled`. Unknown download progress is null. A local stale copy is marked `currency: "stale"`. Omit `localCopy` to hydrate in place. Pass `localCopy: {}` for a managed copy under `~/Movies/reels-analysis/<name>/`, or supply a new local destination. For one selection the default name is the basename (up to 48 Unicode code points) followed by a hyphen and 16 hex digits of the selection hash. Multiple selections use the hash alone. A single selected folder places its contents directly in the destination. Multiple inputs preserve paths relative to their common parent. A trailing slash is accepted. Managed copy folders cannot overlap.

The app issues at most one native request per file per job. An idle dataless file can be requested again by a later job even when macOS still marks it as requested. After the kernel reports local bytes, the app allows at least 60 seconds for conflicting provider metadata to settle, within the overall download deadline. It confirms the new resident snapshot before copying.

Copying calculates SHA-256 in one pass. If this job observes a file become resident again at the same path and logical size, an intact registered copy can be reused despite a new source inode or modification time. The app updates the source snapshot and reports the full logical size in `copiedBytes`. This reuse checks metadata and does not rehash the source. A size change returns `SOURCE_CHANGED`. Cleanup checks the registered files and folder before deletion. If the folder was already removed manually, cleanup returns `alreadyRemoved` and retires its registration.

`reels_get_app_state` includes `icloudDownloads.jobs` and `icloudDownloads.copies`. Active work survives client disconnect. After an app restart, use the persistent copy IDs for cleanup or repeat start to recheck local residency. A crash can leave unregistered local files that need inspection. Source files and sharing settings are preserved.

## iCloud delivery API — 2026-11-11

Use the existing local backend for delivery instead of generating ad-hoc Swift
commands or treating a local file copy as an uploaded file. The native
`icloud.status` command reuses `ICloudDestinationUploadVerifier` and its native
resource-state reader. Upload completion requires uploaded/not-uploading/no-error;
local download currency is a separate field. Photos move retains its stricter
current-download requirement. Status never invokes move/delete or asks for Photos access.

- `reels_icloud_status {paths}`: one native status snapshot for explicit files
  below `PHOTOSINDEX_EXPORT_ROOT` (default: iCloud Drive `Naver Clip`). Returns
  `checkedAt`, `state` (`completed`, `pending`, `failed`) and per-file flags.
- `reels_set_project_outbound {projectId, expectedUpdatedAt, directory}`:
  bind **one persistent outbound directory per project** inside its single top-level
  content folder, for example `Naver Clip/<date-content>/clip/`. Keep original
  capture groups and channel outputs under that same content folder; do not add
  separate top-level folders for receipts, capture groups, or output channels.
  Read `reels_get_content` first. The binding survives restart and subsequent
  content edits. Repeating the same binding is harmless; choosing another
  directory or overlapping another project's outbound is rejected. An existing
  folder can be adopted; only its files already linked to this project become
  managed outputs. Other contents remain untouched.
- `reels_start_icloud_delivery {projectId, expectedUpdatedAt, files}`:
  each file is `{sourcePath, name, role}` (`final`, `cover`, `document`). `files`
  is the complete current output set and `name` is a stable filename with the
  same extension as its registered source. There is **no per-delivery destination**.
  The saved project outbound is reused. The shared verified-copy primitive
  stages all inputs before replacing managed filenames. Prior managed versions
  and receipts stay under app-local `outbound-history`, never version folders
  in iCloud. Managed files omitted from the new set move to local history.
  Unmanaged filename collisions, symlinks, external edits and overlapping jobs
  are rejected. Sources remain unchanged. Returns a job immediately.
- `reels_get_icloud_delivery {jobId}`: `copying` → `uploading` → `completed` or
  `failed`. Once copying finishes, each call reads native status for the current
  outbound files, and verifies their identity before reporting completion.
  A transient native/read error fails the call, not the job: query
  again with the same ID. An upload error remains visible as pending under the
  existing verifier policy; callers choose when to stop waiting.

`reels_get_app_state.deliveries` lists jobs after a lost response or MCP reconnect;
do not blindly repeat a start. Jobs belong to the current desktop app instance.
The project binding, current filenames, generation and local receipt path
persist across restarts. Read `get_content.project.outbound` and use
`reels_icloud_status` on those current files after restart. Caught publication
errors restore replaced files; local backups preserve prior data. This does not
claim transaction recovery after a process crash. A failed operation never
justifies creating a different outbound folder.

The desktop preload exposes the same service as `window.reels.icloud` with
`configure`, `start`, `get`, `list`, `status` and `readiness`. Dashboard cards prefer current
outbound visuals and refresh their previews when its generation changes. Older
outputs remain in the media/history listing. A new delivery-panel UI is outside
this change.

Build the desktop/MCP and signed native helper, then restart the desktop app and
reconnect MCP clients to discover the new tools. Existing app processes do not
hot-load rebuilt host code.

### Instagram readiness — 2026-11-12

`reels_get_publish_readiness {projectId, channel?: "instagram"}` answers
"can this be posted from the phone now?" from the saved outbound folder. It is
read-only: no copies, hashing, waiting or posting. States, decided in order:

| state | meaning |
|---|---|
| `published` | the Instagram publication is already `published` |
| `not-delivered` | no outbound folder, or nothing delivered yet (generation 0) |
| `incomplete` | the current outbound set lacks `final`, `cover` or `document`; `missingRoles` lists them |
| `changed` | a delivered file is missing or its size differs from the delivery record |
| `upload-failed` | iCloud reports an upload error on any file (often transient, e.g. account unreachable; re-check) or a file outside iCloud |
| `uploading` | iCloud has not finished and reports no error |
| `ready` | all three roles present at their delivered size and uploaded |

`ready: true` only for `ready`. Sizes are compared instead of SHA-256 so the
board can check cheaply; `reels_get_icloud_delivery` still hash-verifies a job.
The `document` role is the post text (caption, pinned comment, reply) that the
phone copies from.

The desktop bridge exposes it as `window.reels.icloud.readiness`. On the board,
a planned Instagram chip shows the readiness label (e.g. `인스타그램 · 게시 준비 완료`)
with the message as its tooltip once the project has a delivered outbound. The
card re-checks when the outbound generation changes and polls every 20 s while
uploading or failed; a failed read keeps the last state and retries. The demo bridge treats a delivered outbound as uploaded.

### Verification commands

```sh
node --import tsx --test tests/unit/publish-readiness.test.ts
npx playwright test -c playwright.web.config.ts tests/web/publish-readiness.spec.ts
node --import tsx --test tests/unit/icloud-delivery.test.ts tests/unit/content-library.test.ts tests/unit/agent.test.ts
swift test --package-path native/photosindex --filter AppCommandRouterTests
npm run test:electron -- tests/electron/icloud-delivery.spec.ts
REELS_ICLOUD_LIVE=1 npm run test:electron -- tests/electron/icloud-delivery.spec.ts
```

The last command writes only a newly created synthetic QA directory under the
iCloud root, checks actual upload via MCP and the desktop bridge, then removes
that QA directory. It never reads or changes Photos assets or existing content.

Verified on 2026-11-11: 383 Node unit tests with a supported macOS locale,
29 focused Swift tests, type/architecture/public-source checks and all required
builds passed. Existing editor MCP integration (2 tests), the new non-iCloud
failure case, and real iCloud copy/upload completion in development and packaged
apps passed. The installed app was updated and restarted with its previous
development mode; a fresh MCP client confirmed three existing delivery files
uploaded. One file was remotely uploaded but not locally current, confirming why
upload status must not require local download currency. No full web suite was run.

The subsequent single-outbound revision passed 389 Node unit tests, type/FSD and
public-source checks, both content-board web tests, and real desktop/MCP tests
that delivered twice into the same iCloud directory, replaced a stable filename,
and read the earlier bytes from local history. After unlocking the Mac, the
installed app was updated and a real project's latest video/cover/text were
published to its fixed outbound directory. Upload completion, current card
previews, and valid resource links were verified. Two former version directories
were preserved locally, leaving one iCloud outbound folder for that project.

## General validation

```sh
npm run check:architecture
npm run typecheck
npm test
npm run build
npm run test:mcp
```

MCP integration tests launch a real non-demo Electron app with an isolated temporary profile and generated synthetic media. They exercise HTTP discovery, live UI updates, revision/dirty-state protection, actual PNG decoding, real video/audio/cover output, cancellation, disconnect and restart. They do not access or delete personal Photos media.

See [interface design](agent-interface.md) and [verification record](mcp-verification.md).


## 제작 프로젝트 연결·병합 — 2026-10-31

`reels_list_project_edits`에서 저장된 영상/카드뉴스 편집의 소유 프로젝트를 확인한다. 편집기가 따로 만든 카드 후보는 `reels_scan_orphan_edits`(읽기 전용)로 찾는다. 정리 절차는 [reels-project-tidy 스킬](../skills/reels-project-tidy/SKILL.md)을 따른다. `reels_link_project_edit`로 미연결 편집을 붙이고, 이미 독립 카드가 있으면 `reels_merge_projects`로 대표 카드에 합친다. 쓰기는 현재 dashboard revision을 사용하며 병합 전 전체 백업 경로를 반환한다. [스키마·동작](production-projects.md).

## Photos location and OCR search — 2026-10-31

`reels_photos_search` accepts `location: {latitude, longitude, radiusMeters}`,
`text`, or both. Dates are optional (`startDate`, `endDate`, inclusive local
Asia/Seoul dates). Without dates the helper reads library metadata across the
available time range. GPS-less assets are excluded only for a location filter;
`missingLocationCount` reports their count in the date scope. Place-name geocoding
is not included: resolve the intended public place to coordinates first.

A search keeps a private in-memory candidate snapshot, newest first, independent
of the current date index. `pageSize` is 1–10 (default 5). For text queries it is
**candidates examined**, not matching results. Continue with
`reels_photos_search_page({searchId, offset: nextOffset, pageSize})` even when a
page has no matches. `nextOffset: null` means that snapshot was exhausted. At most
four snapshots are retained, for 30 minutes; helper restart/eviction requires a
new search. No Photos content is modified, exported, or deleted.

OCR uses Vision on a bounded high-quality 1600px Photos preview (including the representative
preview of a video), not all frames or Apple's private semantic search index.
Korean/English text is normalized for Unicode, case and whitespace. Per-asset
image/OCR failures are returned in `failures`, separately from nonmatches. The
page may be retried while its snapshot is live. Low-resolution previews, unusual
fonts and video-only signage can cause misses. A match returns safe asset
metadata, local capture date, distance when applicable, and matching OCR text;
use the existing date-index/group/inspection tools to inspect adjacent captures.
Text-only library discovery omits filenames to avoid expensive per-asset resource
lookups; use the returned local date and asset ID with date indexing for filenames.
Geographic discovery filters GPS before looking up candidate resources.

Examples:
```json
{"location":{"latitude":35.2,"longitude":129.09,"radiusMeters":300},"text":"간판 글자","pageSize":5}
```
```json
{"text":"메뉴","startDate":"2026-01-01","endDate":"2026-10-31","pageSize":5}
```

Validation: Swift search tests cover distance filtering, missing GPS, stable
pagination, Korean OCR matching, failures, inclusive dates, invalid inputs,
snapshot eviction, permission denial and preservation of the current date index.
TypeScript tests cover schemas and MCP-to-native argument forwarding. Opt-in
`tests/electron/photos-search.spec.ts` exercises real HTTP MCP → Electron →
PhotoKit/Vision in an isolated background profile; set `REELS_PHOTOS_SEARCH_LIVE=1`
only for authorized personal-library QA. `REELS_PHOTOS_SEARCH_AUTHORIZE=1` requests
macOS permission only when explicitly authorized. Reports must stay outside the
public repository (`REELS_PHOTOS_SEARCH_REPORT`).

Verification on 2026-10-31: 100 native tests passed (including actual Vision OCR
of synthetic Korean signage), followed by the added snapshot-expiry regression;
76 TypeScript unit tests, typecheck, architecture boundaries and diff whitespace
checks passed. Live MCP → background Electron → PhotoKit/Vision passed on
an authorized library, with real location candidates and real Korean OCR matches;
image timeouts were returned separately. Personal evidence is kept in the content
workspace, not this repository. Packaged output: `release/photos-search/mac-arm64/Reels Dashboard.app`.
The packaged helper hash was checked against the tested release helper. Existing
running app sessions are not automatically replaced by building this artifact.

## Blog reference extraction — 2026-11-01

- `reels_extract_blog_reference {url, outputDirectory?, name?}`: runs the same in-app extractor as the Blog tab. Writes `<outputDirectory>/<blogId>-<logNo>/` (structures, templates with original text and photo CDN URLs, report, restore viewer), registers it in the Blog tab results and returns `{directory, resultId, blocks, kinds, warnings, fidelity, mobileCrosscheck}`. Omitting `outputDirectory` uses the folder last chosen in the app; with none, the call fails. One extraction at a time, ~10–60 s.
- `reels_list_blog_references {}`: registered result folders with author names, block counts, preview availability and read errors (a moved folder reports an error).
- `reels_link_blog_reference {directory}` / `reels_unlink_blog_reference {id}`: register an existing result folder or remove a registration (files are never deleted). The open Blog tab list refreshes automatically after any link, unlink or extraction.

Details and data policy: [blog workspace](blog-workspace.md#url-추출--2026-11-01).

## Image analysis context intake

Before `reels_start_analysis`, follow [context intake](media-analysis.md#context-intake-before-every-analysis): read the project's authoritative records and `reels_search_analysis({projectId})`, prepare/reconcile context, and pass it with the current analysis `expectedRevision`. Only omit context when the saved context has been checked and is still current. Verify the returned run's context snapshot and terminal state, then inspect representative menu/place searches and unrelated-scene counterexamples. Project title alone is not adequate intake when richer facts already exist. The runtime does not currently reject empty context; do not mistake this operator requirement for an implemented runtime guard.

### Dashboard MCP versus analyzer MCP

`reels_*` tools operate the dashboard from the user's agent. The Codex image analyzer instead receives an invocation-local `reels_analysis` MCP with only `get_analysis_context({})`. This serves a frozen batch snapshot and does not connect to the dashboard's editing or job-start tools. Do not register the full dashboard MCP inside the analyzer. See [isolation scope and verification](media-analysis.md#isolated-codex-invocation-with-a-batch-mcp--2026-10-31).

## Shared input forms — 2026-11-02

`reels_open_input_form {formId}` opens/focuses the common form/result window in the native Dashboard. Creation, saved replies, bounded waiting and application results are exposed by the shared workflow-server MCP `reels_form_*` tools and `npm run forms`. They do not require creating a workflow. See [contracts and CLI](shared-input-forms.md).

## Local cover signature and Clip upload bundle — 2026-11-12

The desktop **설정 → 표지 계정 서명** panel and these tools share the same
private `cover-preferences.json` under the app's user-data directory
(`REELS_USER_DATA` in isolated QA). It is not stored in projects, shared snapshots,
or the repository. The public default remains `@your_account 🌹`.

- `reels_get_cover_preferences {}` → `{signature}`.
- `reels_set_cover_preferences {signature}` → saved `{signature}`. Accepts an
  optional `@`, 1–30 ASCII account characters (letters, numbers, `_`, `.`), and
  an optional ` 🌹` suffix. For example: `{"signature":"@example 🌹"}`.
- Every new `rosy-auto`/`rosy-large` cover preview/render reads this setting once
  when staging its request. `reels_preview_frame`, `reels_start_render` (`cover`
  or `both`) and desktop rendering use that same engine input; the style manifest
  records `signature.text`. Existing files/previews are not rewritten: generate
  a fresh preview after changing preferences. Explicit `rosy-follow` closing-card
  signatures continue to use the saved project's `followSignature` field.

`reels_create_clip_upload_bundle` prepares disposable browser-upload copies.
The desktop exposes the same action under each project card's **클립 업로드 묶음**.
It does not publish or invoke the browser and does not replace the single-outbound
contract above.

Input:

```json
{
  "projectId": "project ID from get_content",
  "expectedUpdatedAt": "dashboard revision returned by get_content",
  "description": "Confirmed Clip description\n\n#travel"
}
```

Optional `videoPath` and `coverPath` select explicit registered output resources.
Without them, selection uses current outbound files first, then the newest
`production.exports.recordedAt` for each role, then a unique registered output.
A tie or multiple resources requires explicit selection (`UPLOAD_SELECTION`);
filesystem modification time and filenames never guess which version is latest.
Video roles are `final`/`draft` (`.mp4`, `.mov`, `.m4v`), cover is `cover`
(`.png`, `.jpg`, `.jpeg`). Missing/stale/symlinked inputs fail; current outbound
bytes must match its saved hashes. A changing dashboard revision also fails.
The description is the exact caller-confirmed string, not an automatic extraction
from a canonical document; its new UTF-8 text file preserves line breaks.

Output: `{projectId, createdAt, directory, sources, files, receipt, cleanup}`.
`files.video`, `files.cover`, `files.description` and `receipt` each contain
`{path, bytes, sha256}`. Each call creates a new private `/tmp/reels-clip-*` folder
with ASCII filenames `video.<original extension>`, `cover.jpg`, `description.txt`
and `receipt.json`. The video is byte-for-byte verified; the cover is decoded
and encoded as JPEG at quality 95. The receipt also records source hashes.
Original media, canonical text, outbound files/binding/history and dashboard
state are unchanged. Explicit choices may intentionally select older registered
outputs; returned `sources` makes that choice reviewable.

Folders are temporary (`cleanup: "temporary-manual-or-os"`): remove after upload,
and expect the OS to clear them eventually. There is no app-triggered automatic
expiry, so a file selection already in progress is not disrupted. Failed creation
removes only its own new folder. After a lost response inspect `/tmp/reels-clip-*`
and receipts before creating another copy. The copies do not prove upload or
publication success. An installed app must be rebuilt/restarted and its MCP
client reconnected to discover these tools; this change does not perform that
installation or restart.

Preload equivalents: `window.reels.coverPreferences.get/set` and
`window.reels.clipUpload.create`. No separate config or exporter is needed in a skill.

Focused validation (synthetic local inputs; no iCloud writes):

```sh
node --import tsx --test tests/unit/clip-upload.test.ts
npm run test:electron -- tests/electron/clip-upload.spec.ts
```

Verification on 2026-11-12: 462 Node tests passed (4 existing conditional skips),
14 bundled editor tests including HDR, the new Electron UI/MCP integration, and
both existing editor MCP integration tests passed. Type/FSD/public-source checks,
web/desktop/editor builds and diff checks passed. `verify:spec` still fails on the
pre-existing Swift AppCommandRouterTests baseline hash mismatch; that file is
unchanged from HEAD. No installed app restart/replacement, real iCloud mutation,
packaging or Naver upload was performed.

## Built-in schedules — 2026-11-25

The desktop app owns a small scheduler (cron trigger, aside action). Tools, all handled by the running app:

- `reels_get_schedules {id?}`: definitions with `nextRunAt`, catch-up cursor, `startedToday`, `lastRun`, `activeRuns` and `fileError` for an invalid hand edit of `schedules.json`.
- `reels_set_schedule {id, name?, enabled?, trigger?, misfire?, limits?, action?}`: create or change one schedule. A new id needs `action.skill`; defaults are `10 18 * * *` Asia/Seoul, catch-up 300 min, timeout 45 min; how often it runs is the cron expression alone (`limits.maxRunsPerDay` is accepted and ignored). `enabled:false` pauses (no delete tool), `enabled:true` resumes and clears `pausedReason`. A changed trigger restarts catch-up at now. The aside executable is not an input.
- `reels_run_schedule_now {id}`: queue one manual run and tick now; returns `runId`. No daily limit; a run queued while the schedule runs ends `skipped/already-running`.
- `reels_get_schedule_runs {id?, status?, limit?}`: run history with trigger, status, reason, Aside session id, exit code, result summary and run folder.

Only the latest missed time runs, within the catch-up window; exit code 0 alone is never success. See [built-in scheduler](scheduler.md).

## Silent looping GIF — 2026-11-12

`reels_convert_gif {sourcePath, outputPath, start?, end?, crop?, width?, fps?, dither?, maxBytes?, overwrite?}`
(CLI `reels convert-gif`) turns a video into a silent, endlessly looping GIF for blog motion clips.
Defaults: whole length, width 480, 15 fps, `bayer` dither; audio and all metadata removed, display
rotation applied, HDR/HLG tone-mapped to SDR on VideoToolbox (CPU fallback). It returns
`outputPath, bytes, width, height, fps, frames, durationSeconds, elapsedMs, accel, attempts, warnings`.
Over 20 MB it warns (Naver's limit is unverified); `maxBytes` lowers fps, then width. The source is
never changed, an existing output needs `overwrite: true`, and the GIF is not registered to a project.
The board media viewer has the same action as **무음 GIF 만들기**. See [GIF conversion](gif-convert.md).
`crop {x, y, width, height}` (0-1 fractions of the displayed, rotated frame; drop the top 15% =
`{"x":0,"y":0.15,"width":1,"height":0.85}`) keeps part of the frame on the VideoToolbox route; width,
fps and `maxBytes` apply to the cropped area and the result returns `crop` with source `pixels` (or `null`).

## GPU slow motion — 2026-11-27

`reels_start_slowmo {sourcePath, outputPath(.mov|.mp4), start?, end?, speed?, fps?, overwrite?}` returns a job;
poll `reels_get_slowmo_job {jobId}` until `succeeded`, `failed` or `cancelled`; `reels_cancel_slowmo {jobId}` stops it.
`reels_get_app_state.slowmoJobs` lists running and recent jobs after a lost response, the latest first and without `result`.
In-between frames come from Apple Vision optical flow warped and blended in Metal, so a 30 fps clip at 0.5x
stays smooth. Defaults: speed 0.5, source fps rounded; up to 60 s of source and 600 s of result. SDR is H.264,
HDR stays HDR as HEVC Main10; audio is removed; the source is never changed and the copy is not registered to
a project. The board media viewer has the same action as **부드러운 슬로우 만들기**. See [GPU slow motion](slowmo.md).

## Transcription & API Credits — 2026-12-06

Built-in audio/video transcription and shared API credit inspection are exposed through MCP and the `reels` CLI (`reels tools --group transcription`):

- `reels_get_api_credits {}`: read-only view of OpenAI/Claude API credit: official key readiness, the balance observation and `exclusiveSpend` (both informational: transcription calls go out whenever the official key is present, with no launch switch and no balance, freshness, expiry or reserve check), `reason` (blocking: `no-key`; informational: `no-observation`, `stale-observation`, `credit-expired`, `invalid-observation`, `invalid-ledger`), and per-feature states (`meeting-notes` and `episode-transcript` are on whenever the key is present). Never returns API keys.
- `reels_transcribe_audio {filePath, context?, feature?, outputPath?}`: extracts mono 16 kHz audio locally via FFmpeg (stripping video, metadata, and original filename) and transcribes with OpenAI `gpt-transcribe` using the shared credit guard. Optional `outputPath` writes a new file (`O_EXCL`, never overwrites). When the provider hears no speech the result is `{text: "", empty: true}` and no file is written; a refused call's error carries the HTTP status and provider error code.
- `reels_transcribe_episode {projectId, sourcePath?, workDirectory?}`: runs local `mlx_whisper` word-timed transcription (`transcript.json`, `words.json`, `transcript.md`) and aligns OpenAI `gpt-transcribe` (`transcript.api.json`, `transcript.api.md`) onto those word timestamps when the official OpenAI API key is present, attaching all outputs to the YouTube episode card. See [api-credit.md](api-credit.md) and [meeting-notes.md](meeting-notes.md).
