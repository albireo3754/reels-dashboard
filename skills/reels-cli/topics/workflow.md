# YAML production workflows

Production workflows (blog production and other YAML definitions) are not `reels` commands. They run on the app's workflow server and have their own skill.

- Read `skills/reels-workflow/SKILL.md` in the repository before creating, resuming or submitting a run. It covers finding an existing run first (`list`, `context <runId>`), creating one from a built-in definition, submitting task and review results, and `restart`.
- With MCP, the workflow tools are on `http://127.0.0.1:4319/workflow/mcp` (`reels_workflow_list`, `reels_workflow_context`, `reels_workflow_create`, `reels_workflow_submit`, …).
- Without MCP, run the workflow CLI from the repository root: `npm run --silent workflow -- <action> ...`. It prints plain JSON without the `{"ok":…}` envelope and exits 1 with a message on stderr on failure.
- Input steps use the shared forms: `reels help agent forms`.

Find the existing run for a card before creating another one, and keep the run id in the card so another agent can resume it.
