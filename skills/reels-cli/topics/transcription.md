# Transcription and API credits

Transcribe a local audio or video file, or the footage of a YouTube episode card, and check whether the OpenAI key those calls need is there.

Tools: `reels tools --group transcription`. With an OpenAI key both transcriptions send audio to OpenAI, which costs credit, so run them only for files the user asked about.

## Before the first call

`reels get-api-credits` shows each provider's key and balance as `.data.credits[]`. Only `reason: "no-key"` stops a call: ask the user to connect the key in the app under 설정 → API 키, and the next call uses it without a restart. A missing or old balance stops nothing: the call goes out and OpenAI's answer decides. Never print a key or ask for one in chat.

## One file

```sh
reels transcribe-audio --file-path /absolute/talk.m4a --output-path /absolute/talk.txt --context 'names that are easy to mishear'
```

- The result is `.data.text`. `--output-path` must be a new file; give one for anything longer than a clip, because no command returns a transcript that was lost and calling again is paid again.
- Files up to 2 hours: wav, m4a, mp3, mp4, mov, m4v, webm, ogg, flac. Only the first 180 characters of `--context` are sent.
- `text: ""` with `empty: true` means no speech was heard. That is an answer, not a failure, and no file is written.
- A refused call carries the HTTP status and OpenAI's code, such as `429 insufficient_quota`. Report that code instead of guessing the balance.

## A YouTube episode

```sh
reels transcribe-episode --project-id <card>
```

`<card>` is the content card of a long YouTube video, from `.data.dashboard.projects[].id` of `reels list-projects --view summary`. The footage linked to the card is transcribed on this Mac with word times (`transcript.json`, `words.json`, `transcript.md`); with an OpenAI key its wording is added as `transcript.api.json` and `transcript.api.md`. `.data.api.status` is `added`, `reused` or `skipped` with a `reason`.

- Give `--source-path` when the card has no footage or more than one video, and `--work-directory` when the footage is not in an `EPxx/source` folder.
- The files are linked to the card, so a card revision read before the call is old afterwards. Read `get-content` again before the next write.
- A long video can take longer than the 180 seconds one call waits. On exit 7 the app may still be working: read `next` until the files are on the card. Finished parts are kept, and calling again later reuses them.
- One episode runs at a time.
