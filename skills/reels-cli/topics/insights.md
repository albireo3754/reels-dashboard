# Instagram insights and YouTube metrics

Read and refresh the private Instagram insights snapshot and the YouTube channel record, and label Instagram media by topic.

Tools: `reels tools --group insights`. Refreshing reads the connected accounts only (GET requests); nothing is posted.

## Instagram

- `reels get-instagram-insights`: connection status, the latest or a selected snapshot, history and topic labels. The whole snapshot is long; `--limit 10` gives the 10 newest posts with `total` and `nextOffset`.
- `reels refresh-instagram-insights`: starts the running app's asynchronous collection of the profile and latest 100 media.
- `reels collect-instagram-insights --source manual|scheduled`: the same collection without the app. It writes one private snapshot and waits until it is saved, uses the same `REELS_USER_DATA` profile, requires an existing token-file connection, never retries and refuses `REELS_DEMO=1`.
- `reels set-instagram-topics`: update topic labels for media of the latest snapshot.

On `INSTAGRAM_AUTH` the read token needs renewing through the existing private token file and account connection. Never paste a token into chat or CLI arguments; the app has no OAuth or automatic renewal. Before persistence, failures say `not_applied`; once persistence starts, read `next` and `hint` before repeating. A busy lock says `retry: wait`; a lock left by SIGKILL requires verifying the owner is gone before manual removal, never age-based takeover.

## YouTube

- `reels get-youtube-metrics`: the stored record (channel, watched episodes, and per video title, privacy, publish time, duration, views, likes, comments).
- `reels refresh-youtube-metrics`: reads the channel's newest 50 uploads and watched videos from the YouTube Data API and stores them.
- `reels set-youtube-watch`: replaces the list of episodes kept on screen, e.g. `[{"label":"EP05","videoId":null}]` before an upload.
