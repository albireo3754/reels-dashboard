# Packaged reel editor engine

The Electron host calls `native/editor-engine/.build/runtime/reels-editor`. Since 2026-12-12 this is a small launcher for `reels-editor.cjs`, the TypeScript engine in `src/engine/render` bundled with esbuild; it draws with `@napi-rs/canvas` (Skia), copied to `vendor/canvas` beside the bundle (electron-builder leaves any `node_modules` folder out of `extraResources`). The packaged app runs the bundle with its own Electron binary as Node (`ELECTRON_RUN_AS_NODE=1`); a development runtime uses the Node that built it (`REELS_EDITOR_NODE` overrides). There is no Python, Pillow or PyInstaller in the build or the runtime any more. FFmpeg, ffprobe, their non-system dynamic libraries, and component licenses live beside it. Runtime execution does not use the original checkout, system Python, Homebrew, or the user's PATH. macOS frameworks and installed Apple fonts remain system dependencies; Apple font files are never bundled.

The currently supported packaged target is **Apple Silicon, macOS 15 or later**, matching the deployment target of the media dependencies. The Swift PhotosIndex source has a lower minimum; that does not establish compatibility for the complete editor bundle.

## Hardware encoding policy — 2026-11-11

Production video encoding no longer selects `libx264` or `libx265` automatically.
SDR reel exports, playback proxies and card-news videos use
`h264_videotoolbox -allow_sw 0`; non-Dolby HDR uses HEVC Main10 VideoToolbox with
software encoding disabled. CPU decoding, image preparation and some FFmpeg
filters can still consume CPU; this is an encoder policy, not a zero-CPU claim.
Playback proxies additionally decode and scale on the GPU when possible; see
[GPU playback proxy](#gpu-playback-proxy--2026-11-12). Its CPU fallback changes only
decoding/filters — the encoder stays `h264_videotoolbox -allow_sw 0`.

The old Dolby Vision CPU branch had a concrete reason: a plain FFmpeg
`hevc_videotoolbox` conversion retained HLG/10-bit but lost Dolby Vision signaling
in a real-input check. The replacement is the bundled `reels-hardware-render`:

- AVFoundation reads 10-bit buffers and original presentation times. Metal/Core
  Image composites the existing PNG overlays without SDR tone mapping. Adjacent
  layers with identical timing are flattened once; template geometry is unchanged.
- AVAssetWriter requires a hardware HEVC Main10 encoder using
  `AVVideoEncoderSpecificationKey` / `RequireHardwareAcceleratedVideoEncoder`.
  Hardware failure is an error, never a silent CPU retry.
- Dolby Vision Profile 8.4 HLG metadata is regenerated for the composited pixels
  (`HDRMetadataInsertionMode=Auto`, `PreserveDynamicHDRMetadata=false`). Ambient
  viewing metadata is propagated. Other Dolby profiles stop with an explicit error.
- FFmpeg remuxes the encoded video and copies the original audio. Both native and
  final outputs are checked for Dolby Vision signaling; final HLG/BT.2020/10-bit
  fields are checked before delivery. No claim of bit-identical video is made.
- Target bitrate follows the source estimated rate, capped by `--dovi-maxrate`
  (80,000 kbps default). CPU-only `--crf` is no longer accepted. The style manifest
  records the actual target, hardware requirement, compositor and frame count.

Implementation follows Apple's [Dolby Vision editing/export guidance](https://developer.apple.com/av-foundation/Incorporating-HDR-video-with-Dolby-Vision-into-your-apps.pdf).
Changing pixels invalidates the original dynamic metadata, so the exporter creates
metadata for the edited result rather than blindly injecting the old RPU.

`scripts/build-editor.mjs` builds and signs the native executable and includes it
in `editor-runtime/bin`; runtime use never compiles ad-hoc Swift. Missing native
runtime or unsupported hardware/profile fails clearly. The legacy content-vault
CLI is separate and is not silently synchronized by this change.

```sh
npm run test:editor-engine
```

The real Dolby Vision input check (an explicitly authorized local file, copied as a short MP4 sample) was part of the Python suite and has not been ported; the unit suite covers the policy (no software fallback, unsupported profile and missing renderer stop before any encoder). Run a real Dolby Vision export by hand after changing `hardware_render.swift` or the Dolby path in `media.ts`.

Verification on 2026-11-11: source/frozen engine tests (13 each), hardware tests
(5, including an authorized real Dolby Vision input), and development/packaged
MCP and card-news Electron checks (4 each) passed. The full Node suite passed
389 tests with concurrency 4; type, architecture and public-source checks passed.
A 2160×3840, 60 fps, 26.766667-second Profile 8.4 input rendered through the
packaged runtime in **33.13 seconds**, targeting 55,065,112 bit/s. The 184,616,488-byte
output retained all 1,606 frames with identical presentation timestamps, copied
audio bytes, HLG/BT.2020/10-bit and Dolby Vision 8.4 signaling. The real-input test
also decoded RPU side data and checked a timed caption disappearing. This is one
machine/input measurement, not a universal performance or quality guarantee.

## TypeScript engine — 2026-12-12

The renderer was a vendored Python package (Pillow, frozen with PyInstaller). It is now TypeScript under `src/engine/render`:

| module | role |
| --- | --- |
| `pil.ts`, `py.ts` | The part of Pillow and Python the layout depended on: RGBA layers, visible bounds, FreeType-like text boxes, banker's rounding, `%g`, and CPython's seeded `random` (the tape texture keeps its torn shape). |
| `overlay.ts` | Fonts, template defaults, safe-zone placement, pin/hook/signature/tape glyphs. |
| `video.ts`, `thumbnail.ts` | Video overlay groups and encoding; cover hook, signature and pin. |
| `covers.ts`, `cards.ts`, `mosaic.ts` | Cover background and follow card; card templates; face mosaic. |
| `media.ts` | ffprobe/ffmpeg, enable expressions, hardware encoding policy, Dolby Vision export. |
| `cli.ts`, `main.ts` | The JSON adapter below and the runtime entry. |

What changed for users: nothing in the request or result contract. Pixels are not identical to the Pillow output, because Skia rasterizes text differently from FreeType. On the comparison run of 2026-12-12 (1080×1920 source; tape, rectangle and pin-only previews, `rosy-auto`/`rosy-large` covers with crop and adjustment, follow card, three card templates) the mean channel difference was 0.2–1.2 of 255, under 0.6 % of pixels differed by more than 48, and manifest bounding boxes moved by at most 3 px. Positions that sat exactly on a safe-zone limit can therefore pass or fail differently than before.

Not ported, because the app's JSON adapter could not reach them: the numbered preset CLI, the `legacy` cover template with the pill badge, and the video hook templates (`food-center`, `lower-left`, `lower-left-detached`). The content-vault CLI keeps its own Python copy and is not affected.

`media.ts` recognizes only enable expressions generated by the engine and never evaluates arbitrary text. Body captions use the rounded microsecond, half-open interval `[start, end)`. Description intervals keep the inclusive `between(t,start,end)` behavior. A persistent pin is independent of timed description layers.

The wrapper honors `place.useDefaultPosition` and `cover.useDefaultPosition`: true omits explicit position arguments so the original renderer chooses its precise defaults; false passes the requested positions. The latest place-guide grouping, centered pin/description, left-aligned cover hook/signature, tape texture, and automatic cover sizing remain in the vendored engine.

## Template adjustments

The editor UI exposes the five existing numbered presets as independent video/cover appearance choices. `place.offsetX/offsetY` map to `--place-offset-x/y`; `cover.hookOffsetX/hookOffsetY` and `cover.placeOffsetX/placeOffsetY` map to their corresponding grouped CLI offsets. These optional frame-ratio fields are bounded to [-1,1], apply after default/manual positions and are preserved by draft validation and MCP patches. UI inputs display percentages. No vendored renderer changes or original content-workspace changes were needed for these controls.

`cover.hookSize` is an optional integer from 1 to 185 at reference width 2160, matching the existing engine's bound. Selecting a cover preset removes this override. Content, timing, absolute positions and offsets are preserved when selecting appearance presets. The same adapter builds preview/export arguments; the 12-test engine suite now also verifies all three video materials, both cover templates, explicit sizing, offsets and preview/export placement agreement.

## CLI contract

```text
reels-editor probe INPUT
reels-editor proxy INPUT OUTPUT_MP4
reels-editor preview REQUEST_JSON OUTPUT_PNG --time SECONDS
reels-editor cover REQUEST_JSON OUTPUT_PNG
reels-editor render REQUEST_JSON OUTPUT_VIDEO
```

The request is `{sourcePath, place, captions, cover}` using `src/domain/editing/editor.ts`. Caption item IDs are UI metadata; the renderer receives only start/end/text. Cover hook newlines become the existing CLI's two-line separator. Source and output must differ. The host owns user file grants, output selection, and project persistence.

- `probe` returns one JSON object with duration, display width/height, HDR/audio flags, and color metadata.
- `proxy` returns `{outputPath, hdrToSDR, accel}`. It creates H.264/AAC playback media with a maximum dimension of 1080 pixels. HDR (HLG/PQ) proxies are converted to BT.709 SDR. `accel` is `"videotoolbox"` when decoding, rotation, scaling and HDR conversion ran on VideoToolbox frames, or `"cpu"` after the automatic fallback to software decoding with zscale/tonemap (hable). This conversion applies **only to the playback proxy**, never to the source or exported edit. See [GPU playback proxy](#gpu-playback-proxy--2026-11-12). Since 2026-11-12 the app does not call `proxy` on import or for every board video: originals play directly, and the host calls `proxy` only as a fallback after the renderer cannot play the original or for an iCloud file that is not downloaded ([policy](editor-workflow.md#원본-직접-재생--2026-11-12)). The host only reads `outputPath`; `accel` and the `Editor notice: GPU proxy unavailable` stderr line are diagnostic.
- `preview` and `cover` return `{outputPath, manifestPath}`. Preview uses the requested time; cover uses `cover.time`.
- `render` emits newline-delimited `{type:"progress", percent, outTimeSeconds}` events and then `{type:"result", outputPath, manifestPath}`. Diagnostic output goes to stderr. A successful FFmpeg exit is required before final completion.
- The host starts the executable in its own process group and cancels that group, so the engine and FFmpeg receive termination together. The engine never creates a detached encoder process.

Every output manifest retains the original resolved placement/style evidence. Project settings remain the reusable editing input; temporary caption-file paths in the engine manifest are not portable project references.

## GPU playback proxy — 2026-11-12

`proxy` first runs a VideoToolbox-only FFmpeg graph:

```text
-hwaccel videotoolbox -hwaccel_output_format videotoolbox_vld -noautorotate -i SOURCE
-vf [transpose_vt=dir=…,]scale_vt=w=W:h=H[:color_matrix=bt709:color_primaries=bt709:color_transfer=bt709]
-c:v h264_videotoolbox -allow_sw 0 -profile:v high -b:v 6M
```

- Frames stay `videotoolbox_vld` from the decoder through `transpose_vt`/`scale_vt` to the encoder (FFmpeg logs `Using input frames context (format videotoolbox_vld) with h264_videotoolbox encoder`). The graph therefore must not contain a software `-pix_fmt` or an output `-colorspace`: either makes FFmpeg insert a CPU scaler that rejects hardware frames (`Function not implemented`).
- HDR sources get the BT.709 conversion inside `scale_vt` (VideoToolbox pixel transfer), which also tags the output BT.709. SDR sources are only scaled, like the CPU route. Output size is computed in the engine to match the CPU route's `scale=1080:1080:force_original_aspect_ratio=decrease:force_divisible_by=2`.
- FFmpeg does not autorotate hardware frames (a rotated source came out squashed and unrotated), so the GPU route disables autorotation and applies the display matrix with `transpose_vt` (ffprobe rotation 90 → `cclock`, −90 → `clock`, 180 → `reversal`). Mirrored or non-right-angle matrices use the CPU route.
- Fallback: a non-zero FFmpeg exit (e.g. a codec VideoToolbox cannot decode, such as FFV1), an unreadable output, a size different from the expected display size, or an HDR output not tagged `bt709` removes the partial file, prints one `Editor notice: GPU proxy unavailable (…)` line to stderr and reruns the previous CPU graph (software decode, zscale/tonemap hable for HDR). Both routes keep `h264_videotoolbox -allow_sw 0`; an encoder failure on the CPU route remains an error.
- The two routes do not produce identical pixels. VideoToolbox's HDR→SDR conversion is a little darker and more contrasty than hable. On the real sample below, mean luma (signalstats YAVG over all frames) was 114.6 for GPU versus 132.0 for CPU; a visual check of the same frame showed neither clipped highlights nor crushed shadows.

Real-input measurement (Apple Silicon, bundled FFmpeg 8.1, 2026-11-12): HEVC Main10 HLG Dolby Vision 8.4, 2160×3840, 60 fps, 62 Mbit/s, 20.78 s.

| route | wall time | output |
| --- | --- | --- |
| previous CPU decode + zscale/tonemap | 102.3 s (user 242.0 s); 419.2 s (user 259.7 s) under heavy load from other jobs | 608×1080 H.264 yuv420p, bt709/bt709/bt709, 1,247 frames, AAC |
| GPU (`accel: videotoolbox`), source CLI and packaged `reels-editor` | 6.4 s (user 1.3 s); packaged 13.8 s (user 1.6 s) under the same heavy load | 608×1080 H.264 yuv420p, bt709/bt709/bt709, 1,247 frames, AAC |

Both outputs are H.264 High, about 6.3 Mbit/s, and decode without errors. CPU user time fell about 160×, so the gain does not depend on how busy the machine is; wall time still varies with load. This is one machine/input measurement. Synthetic checks in `tests/unit/editor-engine.test.ts` cover SDR H.264 (GPU), a 90°-rotated source (GPU orientation matches CPU autorotate within mean absolute difference < 8), FFV1 SDR and HLG sources (CPU fallback), and HLG HEVC (GPU, BT.709 tags, mid-grey stays mid-grey). Mocked unit tests cover command shape, rotation mapping and each fallback trigger. In the integrated app (direct playback first, copy only on failure) a 4-second ProRes 422 Proxy HLG `.mov` (2160×3840) that Chromium cannot decode also took the GPU route: 4.4 s from the CLI, about 3.2 s from the board click to copy playback ([Electron QA](editor-electron-qa.md#원본-직접-재생--gpu-사본-통합--2026-11-12)).

## Build

```sh
node scripts/build-editor.mjs
```

Build-time dependencies: Node 22.12+ with `npm ci` done on Apple Silicon (for `@napi-rs/canvas-darwin-arm64`), Xcode command-line tools, and an installed FFmpeg/ffprobe; Homebrew with x264/x265 only when the private FFmpeg has to be built. The two Swift tools are recompiled only when their source changes (`.build/<tool>.source-sha256`). With a cached private FFmpeg the whole step took about 9 s on 2026-12-12; the PyInstaller step it replaces re-froze Python on every build.

If the installed FFmpeg lacks zscale, `scripts/build-media.mjs` builds a separate FFmpeg 8.1 under `.build/media`, using checksum-pinned FFmpeg source and a checksum-pinned zimg 3.0.6 bottle extracted under `.build/deps`. The bottle is downloaded from the Homebrew registry by that digest (the macOS 15 arm64 build) instead of through `brew fetch`, which follows the host macOS: on macOS 27 it returned a bottle with a minimum OS of 27.0 and the build stopped at the checksum (2026-12-30). It does not replace or relink the installed FFmpeg. `FFMPEG_BIN` and `FFPROBE_BIN` may identify another reviewed build with zscale.

Since recipe 2 (2026-11-12) the private build is self-contained: after `make install` every non-system library (x264, x265, zimg) is copied into `.build/media/lib`, every install name and reference is rewritten to `@loader_path`, the files are ad hoc signed, and each vendored component's license files are kept under `.build/media/vendor-licenses/<name-version>/` (`build-editor.mjs` records them as separate components). libxcb/Xlib are disabled. The build is made in `media.partial` and renamed into place only after verification. A cached build is reused only when its `recipe` matches and it passes the same check (no references outside the build or the system, and an x265 + zscale smoke encode under a minimal environment); otherwise it is rebuilt. An extracted zimg bottle is reused without fetching again. Homebrew upgrades or `brew cleanup` therefore no longer break `.build/media`; Homebrew is needed only when a rebuild happens.

The packaging step recursively discovers Mach-O dependencies, copies non-system libraries, rewrites their install names to relative loader paths, and ad-hoc signs the relocated files. It rejects unresolved or conflicting library names. Licenses and source/version metadata are included per component. The executable, FFmpeg, and ffprobe are checked with a minimal PATH before the staged runtime replaces the previous build.

The FFmpeg configuration includes GPL components. The repository's MIT source license does not override the licenses of packaged canvas/media dependencies. Before distributing an installer, satisfy the corresponding-source and notice requirements for the exact binaries; publishing this repository is not publication of those binary artifacts.

The original Japanese pin style requires the matching Apple Toppan Bunkyu Midashi Mincho ExtraBold font. If unavailable, the engine reports the missing font instead of changing typography or trying to execute a script in the old checkout.

## Validation

```sh
npm run build:editor          # the CLI tests run the built runtime
npm run test:editor-engine     # tests/runtime/editor-engine.test.ts
```

Layer boundaries are checked by `npm run check:architecture` like the rest of `src`. The synthetic HDR proxy/export check of the Python suite (`EDITOR_TEST_HDR=1`) has not been ported. The focused suite covers cue boundaries, persistent pins, timed descriptions, selected-frame previews, default versus manual positions, actual video/cover output, audio retention, progress events, invalid input, source-overwrite refusal, proxy generation, and synthetic HDR proxy/export separation. Frozen CLI test subprocesses receive only a minimal system PATH.

On 2026-12-12 the 16 tests passed against the built runtime (about 59 MB, 12 relocated media binaries/libraries plus the canvas module), run with a minimal `PATH`, and again against the runtime inside a packaged `Reels Dashboard.app`, where the launcher runs the bundle with the app's Electron binary.


## Signed follow cover (2026-10-29)

`covers.ts` adds cover template `rosy-follow` through the same `cover` route used by previews and PNG export. It produces a fixed 1080×1920 center crop with two message lines, one CTA and a Bradley Hand account signature plus optional system rose glyph. No place overlay is rendered. Optional cover fields are `followCta`, `followSignature`, and `followDarkness` (0–0.85); older saved configurations remain unchanged. Cover-only validation omits the place-name requirement; video/both exports retain it. `.style.json` records actual text, fonts, bounding boxes and darkness. Existing vendored renderer files are unchanged.

`EditorBridge.export(project, "cover")` uses the existing cover render service and PNG save dialog. It does not append an end card to a video. UI and agent patch schemas both accept the new fields.

## Separate cover original, crop and background correction — 2026-11-29

`reels-editor cover REQUEST_JSON OUTPUT_PNG` reads an optional `coverSourcePath` (a
MOV/MP4 video or a PNG/JPG/WebP still). Without it the editing `sourcePath` at
`cover.time` is used exactly as before, so older projects render unchanged. The
editing source file is never opened for writing: `output_path` refuses an output
that equals either original.

`covers.ts` prepares the background once per render: frame at
`cover.time` (still images ignore time), `cover.crop` as frame ratios
(`x`/`y`/`width`/`height`, minimum side 0.1, must stay inside the frame), then
`cover.adjust` (`brightness`/`contrast` ±50 %, `saturation` −100…100 %, factor
`1 + percent/100`, applied brightness → contrast → saturation,
with Pillow's `ImageEnhance` arithmetic). Cropping changes the output size; overlays are laid out on the
cropped frame afterwards, so hook, pin and signature keep their colours,
alignment and offsets. `coverBaseline: true` renders the same source and crop
without the correction values — the before/after preview uses it, so both sides
come from the same route.

The thumbnail renderer is unchanged: `cli.ts` passes it the
prepared background as a PNG, then restores real provenance and writes
`cover_source` (path, kind, time, separate), `cover_crop`, `cover_adjust`
(percent, factor, order), `adjust_applied` and `output_size` into
`.style.json`. The follow card uses the same `coverBackground()`
before its 9:16 fit and records the same keys. Cover preview and PNG export run
this identical route, so they agree pixel for pixel. `probe` reports still-image
dimensions with `duration: null`, which lets the app attach a photo as a cover
original without a separate probe command.

Tests: `tests/unit/editor-engine.test.ts` covers a longer two-colour cover video
chosen without touching the 1 s editing source (the time lands past the editing
source's end), a cropped still image with identical preview/export bytes, a
−40 % brightness change that darkens only the background while the hook stays
255, baseline preview with the crop kept, the follow card reading the separate
original, refused crop spill/small crop/out-of-range values, a missing original,
an output that would overwrite the original, and still-image probe metadata.
