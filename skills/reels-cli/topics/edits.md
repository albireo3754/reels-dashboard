# Edits app

Drive the Edits app through Dashboard and its native accessibility helper: open a project, import media, trim, mute, add text and music, export.

Tools: `reels tools --group edits` (19 tools). Read `reels tools <name>` before each new call; every write checks an observed control and an allowed intent before acting.

## One app, many agents

There is one Edits app on this Mac. Before any Edits call, take the shared Edits lease your environment defines, and give it back when you are done. While you hold it, work only in the project you were asked to work on: do not close or switch away from a project another agent or the user left open unless the user asked.

## Order of work

1. `reels edits-status`: the app, helper trust and whether the screen is locked. Stop when the screen is locked or the helper is not trusted.
2. `reels edits-open-project` with the explicit project name or id, then `reels edits-clip-list` to read the timeline.
3. Edits: `edits-import-media` (explicit local files), `edits-clip-trim`, `edits-clip-mute`, `edits-text-add` / `edits-text-set`, `edits-audio-search` / `edits-audio-add` / `edits-audio-volume` / `edits-audio-segment`.
4. `reels edits-export --output-path <new path>`: waits for Edits' own export and copies the result to a new path.

`edits-ax-tree`, `edits-ax-find` and `edits-screenshot` read the window; `edits-ax-press`, `edits-ax-set-value` and `edits-menu` act on one concrete observed control. `edits-ax-find` returns every match and never chooses an ambiguous control for you. Look at `edits-screenshot` before claiming a visual result.
