# YouTube 영상 지표 — 2026-11-29

**인사이트** 화면의 Instagram 아래에서 연결한 채널의 영상 메타데이터를 읽는다. 게시·수정 기능은 없다.

## 연결과 사용

1. Google의 authorized user 형식 인증 파일(`client_id`, `client_secret`, `refresh_token`)을 파일 권한 `600`으로 둔다. 읽기에는 `youtube.readonly`면 충분하다.
2. **조회용 인증 파일 연결**로 선택한다. 앱은 파일 위치만 저장하고, 파일을 고쳐 쓰지 않는다. 접근 토큰은 메모리에서만 갱신한다.
3. **YouTube에서 가져오기**: 채널 업로드 최신 50개와 지켜볼 회차를 `channels`·`playlistItems`·`videos`의 GET으로 읽는다. 실패하면 이전 기록을 유지하고 자동 재시도하지 않는다. 인증 만료는 `YOUTUBE_AUTH_EXPIRED`로 알리고 자동 재인증하지 않는다. 쓰기 범위가 있는 토큰을 써도 앱은 조회(GET)와 접근 토큰 갱신만 한다.
4. 아직 올리지 않은 회차는 `EP05`처럼 이름만 적으면 `업로드 대기`로, ID는 있는데 조회되지 않으면 `확인 대기`로 보인다.

## 값의 뜻

- 필드: 제목, 공개 상태, 공개 시각, 길이, 조회수, 좋아요, 댓글 수와 조회 시점(`collectedAt`). 누적값이다.
- 빈 값(`—`)은 미제공 또는 공개 전이다. 0과 구분한다. 공개가 아닌 영상은 공개 시각과 지표를 저장하지 않는다.
- 유지율·평균 시청 시간·30초 지표는 YouTube Analytics API 권한이 필요해 수집하지 않는다.

## 저장과 도구

앱 user-data의 `youtube-connection.json`, `youtube-watch.json`, `youtube-snapshot.json`(권한 600). 수집할 때마다 `youtube-snapshots/<uuid>.json`을 새로 남기고 `youtube-history.json`으로 찾는다. 공유 웹·`snapshot.json`에는 넣지 않는다.

`reels_get_youtube_metrics`(네트워크 없음), `reels_refresh_youtube_metrics`, `reels_set_youtube_watch {videos:[{label, videoId|null}]}`.
