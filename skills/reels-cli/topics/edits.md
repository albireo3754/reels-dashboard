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

### Instagram 릴스 게시

검토한 릴스의 Dashboard 카드 ID, Edits 프로젝트 UUID, Instagram 계정을 준비한다. 캡션은 카드의 연결 문서에서 가져온다. 특정 판본은 입력 JSON의 `caption`으로 전문(줄바꿈 포함)을 지정한다. `coverPath`에 로컬 PNG/JPEG 절대 경로를 넣으면 표지 가져오기를 수행하고, 생략하면 영상의 첫 화면을 쓴다.

```sh
reels publish-instagram --project-id "$CARD_ID" --edits-project-id "$EDITS_UUID" --account "$IG_ACCOUNT" --mode check
reels publish-instagram --input-file publish-now.json
reels publish-instagram --project-id "$CARD_ID" --mode status
```

`publish-now.json`에는 `projectId`, `editsProjectId`, `account`, `mode: "now"`를 넣는다. `check`는 문안·파일·앱 권한을 조회한다. `now`는 Edits 점유권을 받아 FHD/30/SDR로 내보내고, 전체 공개·계정·문안을 확인한 뒤 Share를 한 번 누른다. 공개 성공은 `state: "confirmed"`와 `url`로 확인한다. `pending`이면 같은 공유 창을 열어 둔 채 `status`로 조회한다.

실제 화면 검수에는 같은 입력에 `--dry-run`을 붙인다(`--input-file` 사용 시 JSON 안에 `"dryRun": true`). 캡션·표지를 넣은 공유 창에서 멈추며 `state: "prepared"`, `previewPath`, 다시 읽은 캡션과 계정을 반환한다. 이미 공개한 카드도 검수할 수 있다. 게시 결과 대기 중인 창은 그대로 보존한다.
