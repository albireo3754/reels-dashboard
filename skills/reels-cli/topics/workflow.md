# YAML production workflows

Finding, reading, creating and submitting production runs (blog production and other YAML definitions) with `reels workflow <action>`.

The runs live on the workflow server the app runs. The workflow MCP tools (`reels_workflow_list`, `reels_workflow_context`, … on `http://127.0.0.1:4319/workflow/mcp`) have the same actions.

How to work through a run is in `skills/reels-workflow/SKILL.md` of the repository: read it before creating, resuming or submitting one. This page is only about the commands.

1. `reels workflow list --project-id <card>` finds the card's runs, the newest first: `.data.runs[]` has `runId`, `title`, `workspace`, `status`, `definition` and `step`. Look here before creating another run, and keep the run id in the card so another agent can resume it.
2. `reels workflow context <runId>` reads the pending task: instruction, input hashes, required outputs, and the `runId`, `taskId` and allowed outcomes under `.data.submit`. `get <runId>` is the whole run and is usually too long to read at once.
3. `reels workflow validate-definition --input-file <json>` checks a definition and shows which steps a new run would skip; `reels workflow create --input-file <json>` starts the run. Both take `--input <json|->` as well.
4. `reels workflow submit --input-file <json>` records a task or review with `{runId, taskId, outcome, summary, evidence}`. Read the context again afterwards.
5. `reels workflow restart <runId>` issues the task again after tracked inputs changed. Do not restart only because the chat changed.

`reels workflow <action> --help` lists the fields of the JSON input. For `execute`, `job` and `stop` (one step by a Codex job, only when the user asked for it), `recall-read`, `recall-append`, `experience-save`, `experience-media` and `followups-open`, start there too.

When it fails:

- Exit 3 `WORKFLOW_OFFLINE`: no server, and nothing was sent. The app runs it; without the app, `npm run start:server` in the repository does. `REELS_WORKFLOW_URL` selects another server. `REELS_USER_DATA` does not.
- Exit 5 `STALE_TASK`: the run is at another task. With `writeOutcome: "applied"` this very result was recorded before, so there is nothing to repeat.
- Exit 5 `STALE_INPUT`: tracked files changed after the task was issued. Read them, then `restart`.
- `writeOutcome: "unknown"`: run the `next` read before you repeat anything. The server also answers this way for an error without a code, such as a missing evidence file.

Input steps use the shared forms: `reels help agent forms`. The user answers them, not you.
