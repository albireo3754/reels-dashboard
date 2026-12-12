# After-work autopilot

The after-work queue read from the Linear copy and the dashboard: what to look at today, what waits for review, and the automatic tick that reserves prepared work. Works without the app.

`reels autopilot <command>`:

| Command | What it does |
| --- | --- |
| `status` | Queue, occupancy, running reservations, freshness, pause and the last tick. Reads only. |
| `today` | The one item to look at today, with why now, the one decision needed and when it is done. |
| `inbox` | Every review item with what holds it, where it closes and what a local `resolve` would leave; `data.text` is a short phone summary. Reads only. |
| `tick [--dry-run] [--refresh-only]` | The automatic path: at most 3 automatic reservations, nothing starts while 3 or more items wait for review. `--dry-run` changes nothing. `--refresh-only` renews the Linear copy and `today.md` only, at any hour, and never reserves or starts work. |
| `run --manual <key>...` | Start items now, outside the 3-slot limit. Keys come from `status` or are Linear identifiers. |
| `resolve <key>` | Close an `awaiting_review` reservation. |
| `pause [--reason <text>]`, `resume` | Stop or allow automatic starts; manual runs are not affected. |
| `refresh-linear [--dry-run]` | Read Linear without a model through a Keychain API key (service `reels-dashboard-linear`). |
| `connect-linear`, `disconnect-linear` | Store or remove that key. `connect-linear` runs only in a terminal and never takes the key as an argument; do not ask the user to paste it. |

`execute` is internal: the tick starts it with a run token. `AUTOPILOT_BUSY` (another tick holds the lock) exits 6; `LINEAR_*` failures exit 4. Under `REELS_AUTOPILOT_AUTOMATED=1` a manual run is refused. See `docs/autopilot.md` in the repository.
