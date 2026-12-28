# Application architecture

The desktop app combines an Electron host, a shared React renderer, and a bundled macOS PhotosIndex helper. The existing native application is a migration source, not an installation prerequisite for the finished app.

## Layers

`src` is divided by role first and by domain inside each role. Since 2026-12-26 this replaces the earlier `shared` / `entities` / `features` / `app` / `renderer` folders. To place a new file, use the ordered list in [agent workflow](agent-workflow.md#어디에-두나--2026-12-26); this section explains the structure behind it.

```text
shared/lib ← shared/node
shared/lib ← domain ← engine ← backend ← middleware ← agent ← desktop
shared/lib ← domain ← middleware/ipc ← frontend
```

| Folder | Holds | Does not hold | May import (besides itself) |
| --- | --- | --- | --- |
| `backend/<domain>` | Use-case services, stores, integrations of one domain | Electron, React, exit codes, HTTP status, MCP result shapes | `shared`, `domain`, `engine` |
| `engine/<engine>` | Rendering, FFmpeg, Swift helpers and model runners | Business order, stores | `shared`, `domain` |
| `frontend` | React screens and the design system | Node, backend code | `shared/lib`, `domain`, `middleware/ipc` |
| `middleware` | Transport, trust and locks of incoming requests, and observability | Business rules, outgoing clients | `shared`, `domain`, `engine`, `backend` |
| `middleware/ipc` | Neutral ground: the bridge contract, sender trust, the web and demo bridges | Node, packages | `shared/lib`, `domain` |
| `agent` | Tool definitions, the MCP and CLI adapters, batch commands and evals | Business rules, store implementations | `shared`, `domain`, `engine`, `backend`, `middleware` except `middleware/ipc` |
| `domain/<domain>` | Zod schemas, types and pure rules that every role shares | IO, Node, DOM | `shared/lib` |
| `desktop` | Electron windows, IPC registration, lifecycle, service creation | Business rules | Everything except `frontend` |
| `shared/lib`, `shared/node` | Small helpers that know no domain: `lib` runs anywhere, `node` needs Node | Code that names a domain | `node` may use `lib` |

- `desktop/preload.ts` is narrower than the rest of `desktop`: `shared/lib`, `domain`, `middleware/ipc` and `desktop/build-identity.ts` only.
- Inside `frontend` the order is `ui`, `blog-frame` ← `features` ← `screens` ← `shell` ← `main.tsx`. Two features do not import each other, and neither do two screens; a file directly in `screens`, such as `pages.ts`, is shared.
- Folders inside `domain`, `engine` or `backend` may use each other as long as no cycle appears. Type imports count.
- A folder with an `index.ts` is used through it from outside. A folder without one is used file by file; do not add a new barrel.
- `src` does not import `scripts`, `pipelines`, `tools` or `apps`. `scripts` and `pipelines` may use `shared`, `domain`, `engine`, `backend`, `agent/batch` and `agent/evals`.

`npm run check:architecture` enforces all of this, plus the external packages and the global names each layer may use, and what `src/desktop` may hold directly. Code in `src` names a module by a literal path, because the check cannot follow a computed one; `src/agent/evals/runner.ts` is the one exception. The rules are data in `scripts/architecture-rules.mjs`. The imports that still break them are listed with a reason in `scripts/architecture-baseline.json`; that list and the line limit of `src/desktop/main.ts` only shrink.

### Domains

One name is used across the roles, so a domain is found the same way everywhere. The checker accepts only these names, plus `storage`, `warehouse` and `migration` in `backend`. Not every domain has a folder in every role.

| Domain | Screens (`frontend/features` unless noted) | CLI tool group |
| --- | --- | --- |
| `content` | `content-board`, `project-grouping`, `topic-selection` | `content` |
| `editing` | `card-news`, `editor-templates`, `subtitle-files`, `screens/editor` | `editor`, `render` |
| `publishing` | `screens/projects` | `delivery`, `edits` |
| `blog` | `blog-workspace`, `canonical-blog` | `blog` |
| `workflow` | `input-forms` | `forms` |
| `photos` | `route-map`, `screens/photos` | `photos` |
| `analysis` | `media-analysis` | `analysis` |
| `planning` | `weekly-goals`, `publication-calendar` | `planning` |
| `autopilot` | `after-work-autopilot` | none; `reels autopilot` works without the app |
| `insights` | `instagram-insights`, `youtube-metrics` | `insights` |
| `credit` | `api-credit` | `transcription` (`reels_get_api_credits`) |
| `transcription` | `screens/transcription` | `transcription` |
| `scheduler` | none | `scheduler` |
| `workbench` | `dev-workspace` | none |
| `briefing` | `screens/settings` (`MobileBriefing.tsx`) | none |
| `reporting` | none | none; `reels report` works without the app |

`workspace-shell` and `ui-inspector` belong to the shell, not to a domain.

### The app shell

`src/frontend/shell` holds what outlives a single screen. `App.tsx` draws the frame: toolbar, menu, messages, terminal drawer and dialogs.

- **State** is in `use-shell.ts`, which puts together one hook per concern: `use-dashboard.ts` (the cards, what is derived from them, the open card), `use-board-view.ts`, `use-photos-connection.ts`, `use-screen-requests.ts` (one screen asking another to open something), `use-terminal-drawer.ts` and `use-shell-status.ts` (the operation under way and its message).
- **Screens** are records in `tabs.tsx`, one per `Tab`: when the menu lists it, what it draws and where. To add a screen, add its words to `src/frontend/screens/pages.ts`, its record, and its place in the menu order and the body order.
- `kept` in a record means the screen is mounted from the start and only hidden, so unsaved edits and open documents survive a visit elsewhere. The editor, card news and blog are kept; every other screen starts over.
- **Stylesheet order** is in `style-order.ts`, which `App.tsx` imports first. Without it the cascade would follow whichever shell file imports a screen first.

`tests/web/app-shell.spec.ts` checks the menu, the page order, the kept screens and the shell's own bridge calls.

### Four transports, one use case

A request reaches the same `backend` service by IPC, MCP, the CLI socket or local HTTP. Each transport unpacks the input, calls the service and wraps the result. Revision checks, `*_BUSY` guards, defaults and order belong to `backend`, so that they hold whichever way a request came in. Parts of `src/desktop/ipc` (the busy checks before cards are merged or an edit is linked, the insights lookup after an Instagram post, the one-at-a-time check of Notes recordings) and the tool handlers in `src/agent/tools/groups` still hold such rules themselves; put new ones in `backend`.

| Transport | Entry | What it checks before the service runs |
| --- | --- | --- |
| IPC (the app window) | `createHandle` in `src/desktop/ipc/register.ts`, names in `src/middleware/ipc/channels.ts`, contract in `src/middleware/ipc/contract.ts` | `trustedIpcSender`: only the main frame of the live dashboard window |
| MCP (`127.0.0.1:4319`) | `src/agent/mcp/http.ts` | Loopback Host, own Origin if one is sent, request and response size, a 180 s limit, and the tool locks (`KeyedLock` in `src/middleware/agent/locks.ts`, with the lock each tool record names) |
| CLI socket (`reels <tool-slug>`) | `src/middleware/agent/agent-socket.ts` | An owner-only socket file and a per-run token, request and response size, a 180 s idle limit; no tool locks |
| Local HTTP (workflow, forms, blog editor) | `src/middleware/workflow-http/server.ts`, `src/middleware/blog-http/server.ts` | Exact loopback Host and Origin; the blog editor also requires a same-origin JSON body for writes |

- MCP and the socket share one dispatch (`src/agent/connect.ts`) over the tool records in `src/agent/tools`. Each tool is one record in its group's file, `src/agent/tools/groups/<group>.ts`: description, input schema, effects, lock, CLI example, what to read after a failure, and the handler. `src/agent/mcp` and `src/agent/cli` only read the records, so a tool is added there once and both gain it. The fields are described in `src/agent/tools/model/tool.ts`.
- `ipcMain` is used only in `src/desktop/ipc/register.ts`, so no channel can skip the sender check. `src/desktop/ipc/<domain>.ts` answers the channels of one domain with the services and app state in `IpcContext`. `src/desktop/main.ts` calls those files; it gets the services from `createServices` (`src/desktop/services.ts`) and every bundled path from `src/desktop/runtime-paths.ts`. A service that has to ask the user something takes the question as a function: `createServices` fills it with a dialog from `ServiceHost`, and a test answers it directly.
- To add a channel, put its name in `src/middleware/ipc/channels.ts`, call it in `src/desktop/preload.ts`, answer it in `src/desktop/ipc/<domain>.ts` and add the method to `DashboardBridge`. `tests/unit/desktop-ipc.test.ts` compares the preload and the demo main process with the table. `tests/unit/desktop-use-cases.test.ts` runs the main process with demo mode off, against stand-ins for the native tools and the network.
- Commands that work with the app closed are in `src/agent/cli/offline` and call `backend` directly. A backend service throws its own error, and the command turns it into a `CliError` with the code and exit code (`offline/autopilot-errors.ts`, `offline/briefing-draft-errors.ts`, `offline/store.ts`). It takes the values it needs as arguments; the command reads the options, the environment and the checkout it runs from. A command that needs the running app goes through the socket. `reels workflow` (`src/agent/cli/workflow-command.ts`) is the one that asks the workflow server instead, over HTTP; its actions and the `reels_workflow_*` MCP tools come from `src/agent/workflow/actions.ts`.
- Each of those commands is one record (`src/agent/cli/command.ts`): its action words, positionals, options, effects and examples, and a `run` that gets the parsed values. The router, the help pages, completion, suggestions and `reels tools` read the record, so a new option is added there once. List a new command in `src/agent/cli/builtins.ts`. The tables and lists of commands, groups, topics and error codes in the documents come from the records too (`src/agent/cli/docs.ts`, `npm run cli:docs`). What a command has to follow is in the [CLI rules](cli-rules.md). `blog-outreach` is the exception that hands its arguments to a Bun program unread; a test compares its record with that program's own table.

### Rebasing a branch made before the move

`scripts/architecture-moves.json` maps every old path to its new one, and `scripts/architecture-move.mjs` applies it. Older records such as [Workdesk adoption](workdesk-adoption.md) keep the old paths; look them up in the same file. The tool has no preview and changes the working tree at once, so start from a clean one.

`npm run check:architecture` fails while a file sits at one of the old paths.

1. Run `git rebase origin/develop`. Git follows renamed files, so most edits land in the new place. `src/shared/contracts.ts` was split and deleted; put a change to it in the file that now holds the name (`splits` in the moves file).
2. For each file the branch adds in an old folder, add an `"old path": "new path"` line under a step of `moves`, usually the step that moved its neighbours.
3. Run the steps in order. Files that already moved are skipped, and imports that still name an old place are corrected.

   ```sh
   for step in S2 S3 S4 S5 S6 S7 S8; do node scripts/architecture-move.mjs --step $step || break; done
   ```

4. Fix the lines the tool prints as "by hand", then run `git add -A`, `npm run check:architecture`, `npm run typecheck` and `npm test`.

## Shared interface

The renderer receives a `DashboardBridge` with these operations. It never imports Electron or Node APIs:

- `mode`: `desktop`, `demo`, or `web`.
- `request(method, args)`: the eleven PhotosIndex commands, with string argument maps matching the native protocol.
- `saveDocument(name, data)`: save a decision or plan JSON in private application storage and return its path.
- `openDocument()`: user-selected JSON document, returning `{path, data}` or null for cancellation.
- `chooseDestination()`: choose an export directory.
- `imageURL(path)`: materialize a renderer-safe image URL for evidence returned by this session.
- `loadDashboard()` / `saveDashboard(value)`: persistent project state.
- `exportSnapshot()`: export an explicitly shared, allowlisted dashboard snapshot for the web build.
- `syncSnapshot(endpoint, token)`: send that snapshot to a configured HTTPS endpoint; credentials remain transient.

The Photos/editor Electron host validates methods and arguments, launches its bundled helper and CLI, and isolates the native socket from a separately installed PhotosIndex application. Its media bridge does not expose arbitrary shell execution or unrestricted file reads. The separate desktop-only [development workspace](development-workspace.md) owns explicitly started local terminal sessions for Codex, Claude Code, a shell, preview and checks. Terminal input runs with the user's local privileges; it is not part of the Photos MCP or web snapshot bridge.

## Renderer modes

Desktop mode supports all PhotosIndex workflows. Demo mode uses a clearly marked synthetic fixture and is explicitly selected for browser and Electron UI tests. Web mode loads a versioned snapshot and remains read-only: it cannot authorize Photos, index local media, or apply copy/move operations. Empty or unavailable data must never silently become demo data.

The same React dashboard components are used in desktop and web builds. Sites can host the static web output and snapshot, or supply the documented JSON endpoint. Publishing an actual Site is separate from making this application connectable to Sites.

## Native boundary

Preserve the complete upstream Swift test suite. Keep PhotoKit, Vision, decision validation, export integrity, verified move, and recovery journals in Swift. The native helper stays macOS-specific even though the renderer is portable. A packaged app must locate the included helper, CLI and resources without depending on the migration source checkout.

PhotoKit permission, live library access and packaged process identity require native QA. Fixture UI tests are not evidence of live PhotoKit behavior. Destructive library operations are verified with existing isolated tests; do not delete personal photos as an automated QA step.

## Data ownership

Photo library metadata, evidence, decisions and receipts stay local. New project state is stored under the desktop application data directory. Existing content documents remain authoritative for their prose; this milestone does not rewrite them. Web snapshots contain only selected project titles, stages, next actions, dates and explicit public links; no local paths, source asset identifiers, OCR, exact location or recovery journals.

Native command requests use the current index-run identifiers. Persistent project identifiers are separate, and stale native runs must be re-indexed before new operations. Copy and move plans keep their distinct digests; the UI must show and explicitly confirm the destructive meaning of a move.

## Shortcuts

Workdesk #4, #9, #18, #61 and #65, adapted as described in [Workdesk adoption](workdesk-adoption.md) (section "Workdesk #42–#66 structure and shortcut adoption").

- `src/shared/lib/keymap.ts` is the only key registry. `KEY_ACTIONS` holds the normal bindings in dispatch priority order, `MODE_ACTIONS` the bindings that are live only while their mode is on (the only ones allowed to bind a bare key, currently `exitInspect: "Escape"`), and `HOST_ACTIONS` the subset matched by the Electron host. It is pure TypeScript, so main, preload, renderer and tests share it.
- Keys are matched on the physical `KeyboardEvent.code` (`KeyK`, `Digit1`, `BracketLeft`), so a Korean or other layout does not change a binding. Modifiers must match exactly. IME composition (`isComposing` or Chromium's `keyCode` 229) never matches.
- `HOST_ACTIONS` (`⌘N/T/W/1–9`, `⇧⌘C`) are matched in `src/desktop/main.ts` through `before-input-event`, in development mode only, because the cross-origin preview iframe and xterm own keyboard focus and the top renderer would never see those keys. Main sends only the action name over `workbench:shortcut`; preload passes only string payloads on.
- Every renderer action goes through `ShortcutsProvider` (`src/frontend/ui/shortcuts`): one window bubble-phase keydown listener for normal actions, one capture-phase listener for `MODE_ACTIONS` so a live mode pre-empts the focused element, and one capture-phase mouseup listener for the fixed side-button table (button 3 → `goBack`, 4 → `goForward`). Components register with `useShortcut(action, handler, live?)`; the most recently mounted registration wins, and `preventDefault` runs only when the action is live. A live action's auto-repeat is consumed (`preventDefault`) but does not re-run the handler, so holding `⌘[` never falls through to browser history. `⌘K` and `⌘[`/`⌘]`/side buttons are not live while the content form (`dialog[open][data-modal-form]`) or a UI inspect session (`html.reels-inspecting`) is open.
- No component adds its own window or document keydown listener for an app shortcut. The exemptions are in-widget editing keys that are not app actions:
  - search-dialog arrows, Enter, Home/End and Escape (`WorkspaceToolbar`);
  - Enter-to-send in `BlogChat` and the inspector comment box (with the IME guard);
  - `CanonicalBlogEditor` editing keys (⌘S save, Escape cancelling a suggestion request, the `FormattingToolbar` palette's Escape) and the editing keys in `src/frontend/blog-frame/frame-script.ts`, which run inside the editor frame;
  - focus handling for modal dialogs in `CanonicalBlogEditor` (the content form is a native `<dialog>` in `src/frontend/screens/projects/ProjectDialog.tsx`).
- What a shortcut hint shows equals what the key does. Display and dispatch call the same rule function: `workbenchShortcutTarget` (dev-workspace `model/shortcut-target.ts`) for `⌘1–9`/`⌘W`, `canBack`/`canForward` (workspace-shell `model/navigation.ts`) for `⌘[`/`⌘]`. Holding ⌘ reveals `<ShortcutHint action>`; the held state lives in a separate context, so only hint consumers re-render.
- Key strings are never hardcoded in UI text; they come from `formatKey(keymap[action][0])` in macOS modifier order (`⌃⌥⇧⌘`, so the inspector reads `⇧⌘C`). Labels that name every binding of an action join them, as the search button title does (`검색 (⌘K / ⌃K)`); the inspector's `검사 끝내기 · Esc` reads `exitInspect` the same way.
- When an action is added or changed, update `keymap.ts`, `tests/unit/keymap.test.ts` (including the conflict check) and the shortcut tables in [development workspace](development-workspace.md), [window layout](workspace-shell.md) and the README together.

Known limitation: while the preview iframe (or other cross-origin content) has focus, renderer-scope shortcuts (`⌘K`, `⌘[`/`⌘]`, Escape), the mouse side buttons and the ⌘-hold hints do not work there; only the host actions reach the app.

## Shared helpers and test boundary

- `src/shared/node/fs.ts` (Node only): `writeFileAtomic`/`writeJsonAtomic(file, value, {mode})` (unique temp file, removed on failure) plus `isMissing` and `readJsonFile(file, parse, fallback)`. `readJsonFile` is used only where the read semantics match exactly. User-facing error text uses `errorMessage(error, fallback?)` from `src/shared/lib/errors.ts`. See [shared JSON file IO](workdesk-adoption.md#shared-json-file-io--workdesk-66).
- `src/engine/llm/credit-provider.ts`: the only place the paid provider models and list prices live (`creditProviders`), with the reservation bound (`creditReserveUsd`), the strict-JSON request body and headers, the answer payload and the settled cost from a usage line. The app's meeting summaries and inline suggestions and `reels blog-outreach grade` (a separate process, run with bun) all call it, so a model or price change lands once. Spending goes through the shared credit `src/backend/credit/api-credit.ts` (`ApiCreditGuard`: balance, ledger, 10% reserve), which looks up the official key in `src/backend/credit/official-key.ts` (one lookup for the calls and for the settings screen; the format rules are in `src/domain/credit/api-key.ts`); each paid feature is registered in `src/domain/credit/api-credit.ts` (`apiCreditFeatures`) and reserves under its own ID. See [API credit](api-credit.md), [meeting notes](meeting-notes.md) and the [outreach records](../pipelines/blog-outreach-bun/README.md).
- `src/shared/node/private-file.ts` (Node only): the one owner-only rule for the app profile, credentials and ledgers — `isPrivateFile(info, maxBytes?)` (regular file, no group/other bits, owner, size), `isPrivateDirectory(info)`, `ownedByCurrentUser(info)` and `readPrivateFile(file, maxBytes)` (opens with `O_NOFOLLOW|O_NONBLOCK` and checks the handle). Credential readers, the meeting credit ledger and its lock, and the agent connection file call these instead of repeating the check; each keeps its own user-facing error text.
- `src/shared/node/executable-path.ts` (Node only): `userBinDirs(home)`, `withUserBinDirs(env, exists?, home?)`, `searchDirs(env?, home?, exists?)` and `resolveExecutable(name, dirs, exists?)` for the user's own CLIs. The app is launched from Finder with launchd's PATH, so every child that runs `codex`, `ffmpeg`/`ffprobe` or `aside` composes PATH from the caller's value plus the install folders that exist.
- `src/shared/node/find-bun.mjs` (plus `find-bun.d.mts`; plain JavaScript because the build runs it with `node`, and `scripts/find-bun.mjs` re-exports it): `resolveBun(env?)` locates the `bun` executable in one shared order (`REELS_BUN`, `PATH`, `~/.bun/bin/bun`) for both the pre-TS build script (`scripts/build-cli.mjs`) and the CLI builtin (`src/agent/cli/offline/blog-outreach.ts`, which esbuild bundles).
- `src/frontend/ui/useBusy.ts`: `useBusy()` and the pure `createBusyRunner` for screens whose busy wrapper has the same lock, clear and `errorMessage` contract (card news, project grouping). Wrappers with a named busy string or different error formatting keep their own code. See [busy wrapper](workdesk-adoption.md#busy-wrapper-usebusy--workdesk-66).
- `scripts/check-architecture.mjs` also scans `tests/`. A test may import a folder that has an `index.ts` only through that index or a `model/**` pure module; `ui/**` and other internals are rejected, and the path is resolved first so `model/../ui` is caught. `model/` is allowed because an index may pull in CSS through its UI exports, which `node --import tsx` cannot load. `tests` may read inside `backend/warehouse`. The layer rules apply only to `src/`.
