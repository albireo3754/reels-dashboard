# iCloud, local copies and upload bundles

Download iCloud Drive files to this Mac, deliver finished files to a project's iCloud outbound folder, check publish readiness, copy registered media into a folder, and make upload bundles.

Tools: `reels tools --group delivery`. Writes that touch a card take the dashboard revision (`.data.updatedAt` of `get-content`).

## iCloud download

`start-icloud-download` downloads explicitly selected Drive files or folders; add `--wait` to get the answer when it is finished, instead of asking again and again. `get-icloud-download-job --job-id <id>` reads the per-file progress (paged), or waits for a running job with `--wait`, and `cancel-icloud-download` stops it. A wait ends with exit 8 when some files failed: `.error.job.files[].error` says which. If your shell cuts the wait off, run the `next` command it left; the download goes on in the app. `cleanup-icloud-download-copy --copy-id <id>` removes a local analysis copy the app registered, after checking ownership.

## Delivery to the phone

`set-project-outbound` binds one persistent iCloud outbound folder to a card. `start-icloud-delivery` copies registered files into that saved folder (never a version-specific folder of its own choosing); follow it with `get-icloud-delivery`. `icloud-status` reads upload states of explicit files. `get-publish-readiness` says whether a card can be posted from the phone now (final video, cover and post text in the outbound folder).

## Upload bundle

`create-clip-upload-bundle` makes temporary ASCII-named copies of the video, a JPEG cover, the exact UTF-8 description and a receipt with sizes and SHA-256, for an uploader that cannot take the originals.

## Web draft on the briefing site

`reels briefing-draft put --project-id <card id> --video <file> [--cover <image>] [--copy-file <text>] [--document <file>]` uploads one card's draft to the existing owner-only mobile briefing site; `data.url` is the card's page, where the video plays without a download, with the Mac off too. One active draft per card: `put` replaces it, and the same files answer `unchanged: true`, so repeating it is safe. It never creates a card or another site. A video that is not already an H.264 MP4 within 540x960 goes up as a converted copy; the limits are 32 MiB video, 2 MiB cover, 64 KiB copy text. The video, cover and `--document` are linked to the same card when the app is open (`data.link.state`); with the app closed the upload still happens and the link is reported as `offline`. `reels briefing-draft status --project-id <card id>` reads what the site holds. The key comes from the bridge's Keychain entry; never pass one. Upload only a draft the user asked to put on the site.

## Local media copy without the app

`reels prepare-media --list` shows content cards and their registered media; `reels prepare-media --help` explains copying them into a new folder with a `receipt.json`. It reads the app's saved data directly and works without the app. `reels work-copy --project-id <card> --destination <new folder>` makes smaller copies of a card's footage for analysis instead; `--file <path>`, repeated, takes files without a card.
