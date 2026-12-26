---
name: reels-catch-up
description: Trigger when the user asks to catch up, check where a stale thread, branch, worktree, or PR is at, or clean up old unfinished work.
---

# Reels catch up

Bring the user back into flow on a stale branch, worktree, or PR with minimal cognitive load, or cleanly drop work that is no longer needed. Follow [the agent workflow](../../docs/agent-workflow.md) branch rules (`develop` for development, `main` for live Mac releases only).

## 1. Check live state first (read-only)

Run `git fetch origin --prune` and inspect the current worktree and GitHub state before changing anything:

- Current branch, `git status --short`, and divergence from `origin/develop` (`git log --oneline origin/develop..HEAD`, `git log --oneline HEAD..origin/develop`).
- Associated PR and live checks (`gh pr view` or `gh pr list --state open --head <branch>`), plus open PRs on `albireo3754/reels-dashboard` that touch the same area.

Evaluate four questions:

1. Was this thread's PR already merged or closed?
2. Does the underlying problem or task still exist on `origin/develop` (not already fixed, removed, or superseded by newer code)?
3. Is another open PR or active session already further along on the same work?
4. Is the remaining work still worth the user's attention?

Choose **drop** only when the evidence is clear. When it is a borderline call, choose **continue**.

## 2. Drop path (only when clearly obsolete)

1. Close only the PR and obsolete issues owned by this thread with a concise one-line reason. Never close or merge someone else's PR; if closing in favor of a newer open PR, leave a comment linking the closed PR.
2. Clean up only the temporary resources started for this work (worktree, local branch, recorded dev processes/handles). Leave shared data, unrelated services, and the user's uncommitted local edits untouched and report them if present.
3. Report in 2-3 lines what was dropped, why, and any links closed.

## 3. Continue path (when still needed)

1. **Sync check**: Check if the branch rebases cleanly onto `origin/develop` (`git rebase origin/develop` on a clean branch; use `--force-with-lease` only when pushing an existing PR branch that belongs to this thread). If the architecture on `origin/develop` shifted so much that a clean rebase does not fit, stop and propose a small rewrite path instead of forcing it.
2. **15-second summary** (no long commit logs or diff play-by-play):
   - **What this is**: One sentence on the problem and why it still matters.
   - **Where it's at**: PR/issue link, what is already built, rebase status, and live CI state (`mobile-briefing`) plus the local check results in the PR body.
   - **What's left**: Short bullets for actual blockers or remaining checks (including Mac-only checks if running remotely).
   - **Next step**: One concrete action or single decision to make next.
