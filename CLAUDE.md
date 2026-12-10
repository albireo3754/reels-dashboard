@docs/agent-workflow.md

# For agents reading this file

`docs/agent-workflow.md` is the single public copy of the working rules for Claude and Codex: branches, worktrees, verification and the app's agent surface. Edit the rules there and leave this file as the import above, so the two agents cannot drift apart.

The repository-root `AGENTS.md` is the owner's private, untracked local instruction file (`/AGENTS.md` in `.gitignore`; `npm run audit:public` rejects that path). It is never published, and no public rule may depend on it. [README.md](README.md) maps the screens, code layout and verification commands.
