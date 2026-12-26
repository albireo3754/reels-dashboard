# Video editing and renders

Editing projects in the app: read and patch place, caption and cover settings, preview a frame, render video or cover, make slow-motion copies.

Tools: `reels tools --group editor` and `reels tools --group render`. Project ids here are the uuids of `.data.editorProjects[].id` of `reels list-projects --view summary`, which lists the 10 latest; `--query <part of the name>` finds an older one. The revision is `.data.updatedAt` of `get-project`.

## Before editing

`reels get-app-state` shows the open project, unsaved changes, current time, render jobs and slow-motion jobs. If the user or another agent has unsaved changes open, do not open another project over them; writes are refused with `EDITOR_BUSY` (exit 6) while work is protected.

## Read and patch

```sh
reels get-project --project-id <uuid>        # .data.updatedAt is the revision
reels update-project --project-id <uuid> --expected-updated-at <rev> --patch '{"cover":{"time":7.25}}'
```

`update-project` patches only the fields you send, in separate `place`, `captions` and `cover` sections; omitted fields keep their values. Use the returned `updatedAt` for the next write. `reels list-templates` lists the templates the engine really supports with their current values; do not assume a template's size from its name. `set-cover-source` attaches a separate cover original (video or still) or detaches it with `remove:true`. `import-video` imports a local video without changing the source, and `open-project` shows a project in the app.

## Preview

`preview-frame` needs `--out <new file>`: its parent must exist and the file must not. The JSON result holds only `data.image: {path, mimeType, bytes}`, so open the saved image and look at it before claiming a visual change worked.

## Render

```sh
reels start-render --project-id <uuid> --expected-updated-at <rev> --target video --output-path /absolute/new.mov --wait
reels get-render-job --job-id <id> --wait    # attach later
```

`--target` is `video`, `cover` or `both`; the output path must be new. `--wait` polls until the job ends and maps its state to the exit code (8 failed, 9 cancelled, 10 stopped waiting while the job keeps running). Ending a wait never stops the render; `reels cancel-render` does. Render jobs live in app memory and are gone after an app restart.

## Slow motion and cover signature

`start-slowmo … --wait` makes a slow-motion copy of a video file and answers when it is finished, with the same exit codes as a render. `get-slowmo-job --job-id <id> --wait` attaches later (the flag is `--job-id`) and `cancel-slowmo` stops it. If the id was lost, `reels get-app-state` lists the jobs in `.data.slowmoJobs` with their `outputPath`; do not start it again before looking there. `get-cover-preferences` / `set-cover-preferences` read and save the profile's cover signature used by later previews and renders.
