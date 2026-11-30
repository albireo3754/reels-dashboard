# iCloud, local copies and upload bundles

Download iCloud Drive files to this Mac, deliver finished files to a project's iCloud outbound folder, check publish readiness, copy registered media into a folder, and make upload bundles.

Tools: `reels tools --group delivery`. Writes that touch a card take the dashboard revision (`.data.updatedAt` of `get-content`).

## iCloud download

`start-icloud-download` downloads explicitly selected Drive files or folders; follow it with `get-icloud-download-job` (paged per-file progress) and stop it with `cancel-icloud-download`. `cleanup-icloud-download-copy --copy-id <id>` removes a local analysis copy the app registered, after checking ownership.

## Delivery to the phone

`set-project-outbound` binds one persistent iCloud outbound folder to a card. `start-icloud-delivery` copies registered files into that saved folder (never a version-specific folder of its own choosing); follow it with `get-icloud-delivery`. `icloud-status` reads upload states of explicit files. `get-publish-readiness` says whether a card can be posted from the phone now (final video, cover and post text in the outbound folder).

## Upload bundle

`create-clip-upload-bundle` makes temporary ASCII-named copies of the video, a JPEG cover, the exact UTF-8 description and a receipt with sizes and SHA-256, for an uploader that cannot take the originals.

## Local media copy without the app

`reels prepare-media --list` shows content cards and their registered media; `reels prepare-media --help` explains copying them into a new folder with a `receipt.json`. It reads the app's saved data directly and works without the app.
