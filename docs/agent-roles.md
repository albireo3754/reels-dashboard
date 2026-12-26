# Agent roles: several agents on one app

Reels Dashboard is used by the user and by several assistant agents at once, each with its own job (blog writing, video editing, outreach, analysis, development). They all reach the same app and the same profile through the `reels` CLI. This page says how an agent runtime should hand the CLI to such agents so that each reads only what its job needs and none of them works from a stale copy.

## One source, split by job

The guide lives in the CLI, not in each agent:

- `reels help agent`: the core every agent needs (start, ids, the revision table, sharing the app with other agents, the output contract) and the list of topics.
- `reels help agent <topic>`: one job's guide. Topics: <!-- cli:topics -->`analysis`, `autopilot`, `blog`, `blog-outreach`, `content`, `delivery`, `editing`, `edits`, `forms`, `insights`, `photos`, `scheduler`, `store`, `transcription`, `warehouse`, `workflow`<!-- /cli -->.

Both are embedded in the installed CLI, so they always match the app version the agent is calling. The files are `skills/reels-cli/SKILL.md` and `skills/reels-cli/topics/<topic>.md`; see [CLI usage](cli-usage.md#agent-guide).

## Installing for an agent

Do not copy `SKILL.md` or the topics into an agent's skill folder: the copy goes stale the next time the app updates, and a copied path into a checkout breaks when the checkout moves. Install a thin skill instead, the same text for every agent apart from its topic line:

```markdown
---
name: reels-cli
description: Use Reels Dashboard through the `reels` CLI. Read the installed guide first.
---

1. Run `reels help agent` and read `data.guide`. If `reels` is missing, ask for the app to be opened once (it installs `~/.local/bin/reels`).
2. Before your first call of a kind, run `reels help agent <topic>` for it. Your usual topics: <topics for this role>.
3. Follow the guide over anything remembered from earlier sessions.
```

If an older app answers `reels help agent <topic>` with exit 2, read the full `reels help agent` instead.

## Topics by role

| Role | Topics |
| --- | --- |
| Blog writing and publishing | `content`, `blog`, `photos`, `forms` |
| Blog neighbor outreach (scheduled) | `blog-outreach` |
| Reels / short-video editing | `content`, `editing`, `photos`, `delivery`, `edits` |
| YouTube and long video | `content`, `editing`, `insights`, `transcription`, `edits` |
| Analysis and reporting (reads only) | `insights`, `content`, `warehouse` |
| Workflow and schedule management | `workflow`, `forms`, `scheduler`, `autopilot` |
| Dashboard development | all topics, plus [CLI usage](cli-usage.md) and [MCP usage](mcp-usage.md) |

An analysis or reporting role should call only tools whose `readOnly` is `true` in `reels tools`, plus `reels report`, which only writes its own HTML file. The CLI does not enforce roles yet: the boundary is the guide and the agent's instructions.

## Scheduled and unattended runs

A routine that runs without a person watching should:

- Write the exact command line in the routine text, copied from `reels <command> --help` (for example `reels blog-outreach start <ISO time>`), not a description of it.
- Treat exit 2 as a broken routine, not a bad moment: read stderr or `error.usage`, and report instead of retrying the same arguments every run.
- Treat exit 3 (`APP_OFFLINE`) as "nothing happened" and skip the run; never launch the app.
- Leave `REELS_USER_DATA` unset unless the routine is meant for another profile.
- Avoid running app reinstalls or restarts during another agent's scheduled slots.

## Sharing state

- Revisions (`--expected-updated-at`, `--expected-revision`) are what keeps two agents from overwriting each other. Exit 5 means someone else wrote first: read again and decide; never loop.
- Exit 6 (`*_BUSY`) means the user or another agent holds work in progress. Wait.
- The Edits app is a single shared app: every agent takes the shared Edits lease before using it and leaves other agents' projects open.
- Outward actions (publishing, uploading, sending, `run-schedule-now`) need the user's explicit request for that item, whichever agent performs them.
