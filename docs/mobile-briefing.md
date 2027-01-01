# 모바일 제작 브리핑

현재 사이트: https://example.chatgpt.site

2026-10-28 사용자 요청으로 본인만 볼 수 있는 Sites를 만들었어요. 콘텐츠·촬영 묶음의 상태, 다음 할 일, 날짜 종류, 게시 링크와 연결 자료 메타데이터를 서버 DB에 저장하고 모바일에서 조회해요. 기존 로컬 대시보드의 공개 공유 설정은 바꾸지 않아요.

## 현재 제공

- 브리핑: 검토 대기·편집 중·게시 완료·촬영함 개수와 다음 할 일.
- 콘텐츠: 검색·단계별 필터, 상세 상태와 연결 자료 정보.
- 촬영함: 날짜별 촬영 묶음과 등록된 미디어 수.
- 로컬 앱 MCP → 소유자 전용 서버 메타데이터 동기화: 매분, 연결 상태 heartbeat: 10초.
- 마지막 완료 snapshot은 Mac이 꺼져도 서버에서 조회 가능.

사이트 소스는 [apps/mobile-briefing](../apps/mobile-briefing), 공용 React 화면과 보드 계약은 [packages/briefing](../packages/briefing)에서 관리해요. 데스크톱과 사이트 모두 주간 목표 → 소재 선정 → 오늘 볼 작업 순서로 같은 제작 현황 뷰를 조립해요. 주간 채널 카드·진행률, 소재 후보·근거, 오늘 볼 작업과 판단 기준, 프로젝트의 소스 보드를 공유해요. 데스크톱은 로컬 편집 콜백을 주입하고, 사이트는 완료된 D1 스냅샷을 읽어요. 동기화·파일 중계와 지시 큐는 기존 브리지를 사용해요.

공용 화면의 진입점은 `packages/briefing/ui.ts`, 데이터 계약은 `packages/briefing/model.ts`예요. 모바일의 원격 조회·재연결·인증 만료는 `features/briefing-sync`에서 관리하고, 페이지는 선택 상태와 화면 조립을 담당해요.

### 작업 단계와 게시 상태

대시보드와 사이트는 채널별 게시 기록으로 검토 대기 목록을 계산한다. 모든 대상 채널이 공개되면 완료, 일부만 공개되면 채널 남음, 남은 채널이 전부 예약이면 공개 예약 대기다. 예정 채널만 남아 있으면 제작 중인 일로 두고, 남은 임시저장본은 확인 대상으로 유지한다. 이미 공개한 채널의 워크플로는 실행 기록에서 볼 수 있다.

모바일은 대시보드가 반환한 최신 블로그 워크플로를 별도 표시한다. 이전 호환 버전에는 기존 다음 할 일 앞에 상태를 표시한다. 워크플로가 완료돼도 수동 카드 단계, 예약, 공개 상태는 바꾸지 않는다. 기존 카드 메모는 별도로 유지한다. 원고, 기억 메모 및 내부 워크플로 ID는 이 필드로 전송하지 않는다. 워크플로가 갱신되면 카드 수정 없이도 다음 동기화에서 반영된다.

### 주간 게시 목록과 앞으로의 예약

브리지는 실행 중인 대시보드의 `reels_get_weekly_goals`가 반환한 `weeklyGoalsView` 결과에서 이번 주와 다음 주의 채널별 게시·예약 목록을 보내고, 3주차는 같은 `weekGoals`로 계산한다. 주간 목록은 제목·날짜·상태와 프로젝트 ID만 보낸다. 첫 화면의 공개 예약 목록은 같은 대시보드 예약 대기열의 `booked`와 `beyond`를 시각순으로 보낸다. 주간 게시 기록에는 지난 날짜가 보일 수 있으며, 앞으로의 예약에는 대기열에 남은 항목만 보인다. 사이트는 스냅샷의 목록 순서를 유지한다. 예약 목록 필드가 없는 이전 스냅샷을 열면 다음 동기화를 기다린다는 안내를 표시한다.

### 빌드와 배포

두 앱은 각자의 lockfile과 React 런타임을 사용해요. 새 체크아웃에서는 루트에서 `npm ci`, 사이트에서 `npm --prefix apps/mobile-briefing run install:ci`로 의존성을 설치해요.

- 데스크톱은 `npm run build` 후 `REELS_TEST_BUILT=1 npm run test:web -- tests/web/topic-selection.spec.ts tests/web/weekly-goals.spec.ts tests/web/autopilot-today.spec.ts`로 빌드 결과를 검사해요.
- 사이트는 `npm run build:site` 후 `npm --prefix apps/mobile-briefing run test:built`로 빌드된 Worker와 Chromium을 실행해요. 일회용 로컬 D1에 합성 데이터를 넣어 390px·1280px의 브리핑, 후보 펼치기, 소스 보드를 검사해요.
- 배포 소스는 `npm run audit:public` 후 `node scripts/mobile-briefing/export-site.mjs <빈-폴더>`로 만들어요. Git에서 추적하는 사이트·공용 패키지 파일의 현재 내용을 내보내므로 파일 목록과 diff를 확인해요. 기존 운영 Sites를 새 임시 체크아웃으로 열고 원격 변경을 대조한 뒤, 내보낸 소스로 맞춰요. 체크아웃의 Git과 기존 `.openai/hosting.json`을 유지하고 여기서 다시 Worker를 빌드·검증한 뒤 Sites 도구로 배포해요.
- 공개 저장소의 `hosting.local.json`에는 로컬 바인딩 이름만 있어요. 실제 사이트 ID, 접근 정책, 비밀값과 운영 DB는 기존 비공개 Sites에서 관리해요.


### 스노우볼 전략 판본

`/snowball`은 홈과 같은 ChatGPT 로그인 검사를 거친 뒤 서버에서 전략 판본을 읽는다. 공개 저장소에는 형식과 화면을 두고, 채널 실적을 담은 `lib/private/snowball.json`은 비공개 Sites 소스에서 관리한다. 내보낸 소스를 기존 Sites에 반영할 때 이 파일과 `.openai/hosting.json`을 보존한다. 판본을 교체할 때는 배포할 JSON에서 로컬 경로와 비밀값을 검토하고, 빌드와 `test:built`를 새 데이터로 실행한다. 판본이 없는 공개 체크아웃에서는 로그인 후 빈 화면 안내를 검증한다.

## 로컬 서비스

### 앱에서 사이트 열기·상태 확인 — 2026-10-28

대시보드와 설정 화면의 **모바일 브리핑** 카드에서 사이트를 열고, 동기화 서비스 연결 상태·마지막 서버 저장 시각·콘텐츠와 자료 수를 확인해요. 기존 LaunchAgent가 서버 응답으로 확인한 요약을 `mobile-bridge/status.json`에 원자적으로 기록하고, 앱은 10초마다 읽어요. 마지막 확인 후 45초가 지나거나 요청에 실패하면 연결 끊김으로 표시하며 이전 저장 시각과 사이트 열기는 유지해요. 연결됨은 서비스와 서버 간 통신 상태이며, 모든 로컬 변경이 이미 반영됐다는 뜻은 아니에요.

인증정보는 기존 Keychain에 유지해요. 앱 renderer에는 허용된 사이트 주소와 상태 요약만 전달하고, 사이트 열기는 main 프로세스에서 검증한 HTTPS Sites 주소로 수행해요. 서버 저장 시각은 로컬 파일 수정 시각이 아니라 `GET /api/briefing`의 완료 snapshot 시각이에요. 기존 선택 항목 공유 API와 본인 전용 자동 동기화는 별도로 유지해요.

검증: 타입·FSD·서비스 구문 검사, 상태 만료/주소 검증/민감 필드 제외 단위 검사, 실제 Electron IPC와 사이트 열기·오프라인 전환·설정 카드 검사, 패키징 앱의 동일 검사 통과. 새 빌드는 `release/briefing-connection/mac-arm64/Reels Dashboard.app`이에요.

`scripts/mobile-briefing/bridge.mjs`는 앱의 로컬 HTTP MCP(`REELS_MCP_URL`, 기본 `http://127.0.0.1:4319/mcp`)에 연결해 등록 자료를 읽어요. 인증정보는 macOS Keychain에 보관하고, `com.rosy.reels-mobile-bridge` 사용자 LaunchAgent가 로그인 세션에서 실행해요. 개인 경로와 기록은 앱 user-data의 `mobile-bridge` 아래에만 저장되며 사이트 소스에 커밋하지 않아요. 원본은 이동·복사하지 않아요.

스냅숏은 `reels_list_projects`의 전체 보기로만 만들어요. 앱이 요약(`view: "summary"`)으로 답하면 자료·날짜·게시 링크가 빠진 스냅숏이 되므로, 브리지는 아무것도 올리지 않고 `The app answers list_projects with a summary by default`를 로그에 남긴 채 마지막 스냅숏을 유지해요. 브리지는 앱의 기본값과 상관없이 `{"view":"full"}`로 불러요. `view`를 모르는 옛 앱은 이 호출을 거절하므로, 앱을 옛 버전으로 되돌리려면 브리지를 먼저 되돌려요. 확인: `sh scripts/test-unit.sh tests/unit/mobile-bridge-snapshot.test.ts`.

**기본값이 요약인 앱을 처음 설치할 때는 브리지를 먼저 다시 띄워요.** 떠 있는 브리지는 main 폴더를 pull해도 옛 코드 그대로 빈 인자를 보내요. 앱만 바꾸면 요약을 받아 동기화가 멈추고, 사이트에는 마지막 스냅숏이 남아요. 지금 떠 있는 앱이 `view`를 받으면(`reels list-projects --view summary --limit 1`이 성공하면) 브리지를 먼저 바꿔도 거절되지 않아요.

1. main 폴더에서 pull과 `npm ci`를 마쳐요.
2. `launchctl kickstart -k "gui/$(id -u)/com.rosy.reels-mobile-bridge"`로 브리지를 다시 띄워요. Tailnet 호스트를 쓰고 있으면 같은 `bridge.mjs`를 자식으로 띄우므로 `com.rosy.reels-tailnet-briefing`도 [Tailscale 직접 연결](#tailscale-직접-연결--2026-12-09)의 절차로 다시 띄워요.
3. `mobile-bridge/status.json`에서 `codeRevision`이 main 폴더의 HEAD이고, `projectedAt`이 다시 띄운 뒤의 시각이며, `localRevision`과 `acceptedRevision`이 같은지 확인해요. 동기화는 약 1분 간격이에요. 맞지 않으면 앱을 설치하지 않아요.
4. 새 앱을 설치하고, `projectedAt`이 설치 뒤의 시각으로 바뀌는지와 두 revision이 같은지 다시 확인해요.

`packages/icloud-object-sdk`는 등록 객체의 HeadObject/GetObject/ListObjects 형태 읽기 SDK예요. S3 HTTP/SigV4 호환 서버가 아니에요. Sites 전용 터널을 등록하는 도구가 없어, 준비한 파일 전송 경로는 요청 큐와 R2를 통한 인증된 outbound HTTPS 중계예요.

### 저화질 영상 미리보기

사이트의 `MEDIA_PREVIEWS_ENABLED`를 켜면 Mac은 heartbeat의 `previewsEnabled`를 받아 별도 `/api/bridge/preview-jobs` 큐를 조회해요. 원본 큐는 기존 `mediaEnabled`가 켜졌을 때만 조회해요. 미리보기 작업은 등록된 동영상 키와 SDK ETag가 현재 파일과 일치해야 시작해요. 변환기는 로컬 경로 대신 SDK로 연 읽기 전용 파일 디스크립터를 받아요.

`h264-540-v1`은 표시 회전을 반영해 세로 540×960, 가로 960×540 이내로 줄여요. 비율을 유지하고 작은 영상은 확대하지 않아요. H.264 yuv420p, 초당 최대 30프레임, 영상 비트레이트 상한 1.5Mbps, MP4 faststart를 사용하며 오디오 트랙이 있으면 AAC로 인코딩해요. HLG와 PQ는 `zscale`과 `tonemap`으로 BT.709 SDR로 변환해요.

기본 변환 도구는 `npm run build:editor`가 준비하는 `native/editor-engine/.build/runtime/bin/ffmpeg`와 `ffprobe`예요. 별도 바이너리는 `REELS_PREVIEW_FFMPEG` 및 `REELS_PREVIEW_FFPROBE`에 절대 경로를 지정해요. FFmpeg에는 `libx264`, `aac`, `zscale`, `tonemap`, 그리고 seek 가능한 `fd` 입력 프로토콜이 필요해요. FFprobe에도 `fd` 입력이 필요해요.

완성 파일은 `~/Library/Caches/Reels Dashboard/mobile-preview`의 사용자 전용 캐시에 저장해요. 원본 키·ETag·프리셋이 같으면 실행 중인 변환을 공유하고 이후에는 캐시로 응답해요. 변환 끝에 원본을 다시 확인하고 임시 파일을 원자적으로 확정해요. 변환 중에도 브리지의 heartbeat는 계속되며, 작업별 서버 만료시각과 최대 120초 제한 중 먼저 도달하는 시각에 변환을 중단해요. 종료·취소·실패 시 자식 프로세스와 임시 파일을 정리해요. 구간 작업은 완성된 미리보기의 ETag를 확인한 뒤 최대 2MiB까지 읽어요. 완성 파일은 브리지 재시작 뒤에도 재사용되며 자동 용량 정리나 만료 정책은 없어요.

편집기 런타임을 준비하고 Mac 브리지의 로컬 검사를 실행할 수 있어요.

```sh
node --import tsx --test tests/unit/mobile-preview.test.ts tests/unit/local-object-store.test.ts
```

## 모바일 원본 열기 계약 — 2026-11-29

`MEDIA_READS_ENABLED`가 켜진 사이트에서만 동작해요(꺼져 있으면 `503 MEDIA_NOT_ENABLED`). 읽기는 `GET·HEAD /api/media/<asset-id>`이고, 인증은 기존 사이트 audience를 그대로 써요. 대상은 `sources.latest_run_id`가 가리키는 최신 완료 snapshot의 자산뿐이라, 이전 snapshot에만 있던 자산은 `404 NOT_FOUND`예요. 자산 id만 받고 경로·objectKey는 응답에 넣지 않아요.

- **헤더**: MIME allowlist(`image/png·jpeg·webp·heic`, `video/mp4·quicktime`, `audio/*`)는 원래 타입으로, 그 밖은 `application/octet-stream` + `attachment`로 내려요. 항상 `Accept-Ranges: bytes`, ETag, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, UTF-8 파일명 `Content-Disposition`을 붙여요.
- **범위**: 명시한 `Range`는 2MiB까지만 206으로 답하고(브라우저는 필요한 만큼 다시 요청해요), `Range` 없는 요청은 200으로 파일 전체를 조각내어 흘려요. `bytes=-N` 꼬리 범위와 `If-Range`(ETag 일치 시 범위 유지, 불일치 시 전체)를 지원하고, 읽을 수 없는 범위는 `416` + `Content-Range: bytes */<size>`예요. `HEAD`는 본문 없이 같은 헤더를 돌려줘요.
- **상태 프로브**: `GET /api/media/<asset-id>/state`는 중계를 시작하지 않고 `{"state":"ready"}` 또는 오류 코드·문장만 답해요. 화면은 파일을 열기 전과 미디어 요소가 실패한 뒤에 이 주소로 원인을 확인해 문장을 골라요.

| 코드 | 응답 | 뜻 |
| --- | --- | --- |
| `MEDIA_NOT_ENABLED` | 503 | 사이트의 원본 읽기가 꺼져 있어요. |
| `NOT_FOUND` | 404 | 최신 snapshot에 없는 자산이에요. |
| `DIRECTORY` | 400 | 폴더는 원본으로 열 수 없어요. |
| `SOURCE_UNAVAILABLE` | 404(목록상 없음)·503(읽기 실패) | Mac에서 파일을 찾지 못했어요. |
| `LOCAL_OFFLINE` | 503 | heartbeat가 45초 넘게 없어요(Mac 꺼짐·브리지 중단). |
| `NOT_LOCAL` | 503 | iCloud에서 아직 내려오지 않은 파일이에요. |
| `SOURCE_CHANGED` | 409 | ETag가 달라 원본이 바뀌었어요. |
| `READ_TIMEOUT` | 504 | 브리지가 8초 안에 구간 읽기를 끝내지 못했어요(잠금·디스크 지연). |
| `RELAY_TIMEOUT` | 504 | 브리지가 살아 있지만 16초 안에 구간을 올리지 않았어요. |
| `RELAY_FAILED` | 503 | R2 업로드·조각 검증이 실패했어요. |

브리지는 구간 읽기를 `scripts/mobile-briefing/read-object.mjs` 자식 프로세스로 격리해 8초에서 끊고, stderr의 `SOURCE_CHANGED`·`SOURCE_UNAVAILABLE`·`NOT_LOCAL`을 그대로 전달해요. 강제 종료는 `READ_TIMEOUT`, `INVALID_RANGE`는 `SOURCE_CHANGED`로 올려요. 이 매핑과 argv 순서는 `tests/unit/mobile-original-read.test.ts`가 확인해요.

큐 행은 30초 임대이고, 사이트는 16초까지 기다려요. 읽은 뒤에는 R2 `relay/<id>` 객체와 행을 삭제하고, 보는 사람이 사라져 중계가 끝나면 같은 자리에서 정리해요. 업로드가 시작된 행은 `uploading`으로 표시해 두었다가 상대가 사라지면 무효화해서 늦은 업로드가 스스로 객체를 지우게 해요. 만료된 행·객체는 인증된 heartbeat와 `/api/bridge/jobs` 조회에서 청크 50건씩 정리하고, 끝까지 올라왔지만 아무도 받지 않은 `complete` 행도 만료 뒤 함께 지워요.

검증: `npm run test:media`가 최신 snapshot 한정, 401/503 게이트, 상태 프로브, 전체·구간·꼬리·416, If-Range, MIME 밖 다운로드, 5MB 영상 다중 조각, 네 가지 원본 오류, 16초 `RELAY_TIMEOUT` 중에도 heartbeat·snapshot·briefing 동작, 보는 사람 이탈과 만료 정리, 새 snapshot 이후 이전 자산 404를 실제 `lib/api.ts`(workerd + D1 + R2)로 확인해요. 남은 확인은 실제 휴대폰 재생·다운로드와 잠긴 Mac에서의 장시간 읽기이고, production `MEDIA_READS_ENABLED`는 그 뒤에만 켜요.

## 카드에 올린 현재 검토본

`reels briefing-draft put --project-id <기존-ID> --video <영상> --cover <표지> --copy-file <문안>`으로 한 카드의 검토본을 올린다. 표지와 문안은 생략할 수 있다. `reels briefing-draft status --project-id <ID>`로 revision과 카드 링크를 확인한다. 로그인한 소유자가 링크를 열면 **현재 검토본**에서 영상·표지·문안을 볼 수 있다. 재생은 사용자가 시작한다.

Mac CLI가 기존 브리지 인증으로 최신 완료 스냅샷의 콘텐츠 카드를 지정한다. 영상(MP4, 최대 32 MiB), 표지(JPEG·PNG·WebP, 2 MiB), 문안(UTF-8, 64 KiB)을 기존 R2 버킷에 카드별 단일 객체로 저장한다. 같은 내용은 같은 SHA-256 revision으로 확인하며, 교체 시 이전 revision이 일치해야 한다. 카드 상세를 열 때만 문안을 조회하고 영상은 재생 시 HTTP Range로 읽는다. 업로드가 끝난 검토본은 Mac이 오프라인이어도 재생된다. 이 경로는 원본 열기와 Mac의 미리보기 작업 큐 플래그를 사용하지 않는다.

`npm --prefix apps/mobile-briefing run test:card-draft`가 합성 데이터와 로컬 D1·R2로 카드 범위, 소유자 사이트 인증, 업로드 제한, 교체 경쟁과 부분 재생을 검사한다.

카드가 삭제되면 초안 조회가 차단된다. 해당 R2 객체는 별도 정리 전까지 보관된다. 32 MiB 상한은 로컬 Worker에서 검사했다.

## 원본 열기 범위와 남은 확인

카드에 올린 검토본은 사이트에서 재생해요. Mac에 있는 모바일 원본 열기는 `MEDIA_READS_ENABLED`를 꺼둔 상태이며 화면에서도 준비 중으로 표시해요. 로컬 중계 검사에서는 실제 파일 구간의 일치를 확인했지만, production 상시 서비스의 파일 open은 잠긴 Mac에서 대기해 전체 원본 열기는 검증하지 못했어요. 파일 읽기를 별도 프로세스와 제한 시간으로 격리해 메타데이터 동기화가 함께 멈추지 않게 했어요.

폴더 미디어 수는 마지막 확인 기록을 유지하며 상시 서비스가 iCloud 폴더 전체를 반복 탐색하지 않아요. 원본 열기 활성화는 Mac 접근 상태와 실제 모바일 재생·다운로드를 검증한 뒤 진행해요. 자동 게시, 원본 삭제, 공개 사이트 전환은 하지 않았어요.

## 게시 문안 자동 반영 — 2026-10-28

사용자가 비타민 캡션 수정이 사이트에 보이지 않는 원인 분석·개선·반영을 요청했어요. 기존 동기화는 자료의 파일명·크기와 상태만 전송하고 문안 본문은 제외했으며, 사이트의 DB·API·화면에도 본문 경로가 없었어요.

등록 문서의 `content_id`가 콘텐츠 ID와 일치하는 경우 `캡션`·`댓글 N`·`대댓글 N`의 복사용 코드 블록만 추출해 비공개 서버에 저장해요. 콘텐츠 정본과 내부 메모는 로컬에 유지하며, 미디어 원본 열기와 무관하게 문안 조회·개별 복사가 가능해요. 문안 수정 시각과 미게시 초안 상태, 대댓글의 부모 댓글도 표시해요.

매분 문안 내용을 포함한 해시를 비교하므로 파일 크기와 대시보드 수정 시각이 같아도 문구 변경을 감지해요. 사이트는 30초마다 읽고, 열린 상세도 최신 항목을 참조해요. Mac 연결 중 변경 후 통상 1분 30초 안에 보이며, Mac이 꺼지면 마지막 동기화본을 보여줘요. 이후에도 문안 수정은 콘텐츠 정본에서 해요.

검증: 관련 SDK 단위5개, 앱·사이트 타입 검사, FSD 검사, 로컬 D1 저장/재조회·원본 열기 비활성 상태의 문안 조회, 브라우저 복사 결과·열린 상세의 자동 갱신·390px 모바일 배치. 실제 비공개 배포 성공 후 서버에서 콘텐츠 66개와 비타민의 캡션·댓글·대댓글 3개가 로컬 정본과 문자 단위로 일치함을 확인했어요. 문안이 있는 19개 콘텐츠가 저장됐어요. 원본 열기는 비활성 상태예요. 배포 도구가 반환한 새 호스트로 Keychain의 접속 URL을 갱신했고, 연결 실패 때 매초 메타데이터를 재수집하던 문제도 60초 재시도로 고쳤어요. 검증 결과는 `artifacts/mobile-bridge/publishing-copy-verification.json`에 있어요.

## 홈 화면 앱(PWA) — 2026-10-31

사용자가 다음 작업으로 홈 화면에서 앱처럼 현황 조회를 선택했어요. [이슈 #8](https://github.com/albireo3754/reels-dashboard/issues/8)에서 기존 Sites 브리핑을 기반으로 manifest·앱 아이콘·standalone 표시·설치 안내를 구현했고 로컬 타입·빌드·브라우저 검사를 통과했어요. 2026-11-17 첫 화면 UX 동기화 배포에 포함해 반영했어요. 실제 iPhone 설치·로그인 지속은 기기 확인이 필요해요.

iPhone은 Safari의 공유 메뉴에서 홈 화면에 추가하고, ‘웹 앱으로 열기’가 보이면 켜요. 지원 브라우저에는 설치 버튼을 표시해요. 앱 모드에서는 설치 안내와 긴 도입 설명을 줄여 현황을 먼저 보여줘요. 화면 복귀·연결 복구 때 다시 조회하며 기기 확인 시각과 서버 동기화 시각을 구분해요.

오프라인 캐시는 개인 데이터가 없는 연결 안내 HTML만 저장해요. 인증된 페이지·API·미디어·제작 정보는 캐시하지 않아요. 401/403/인증 리다이렉트 때에는 기존 내용과 상세를 지워요. 390px 화면·설치 이벤트·standalone 감지·오프라인 재열기·온라인 복구·인증 거부·캐시 경계를 자동 검증했으며 실제 iPhone 홈 화면 설치·로그인 유지는 별도 기기 확인이 필요해요.

모바일 원본 열기는 [이슈 #13](https://github.com/albireo3754/reels-dashboard/issues/13)으로 분리했고 아직 비활성이에요. 기존 사이트의 허용 사용자 범위도 유지해요. 자세한 설치/검증은 별도 사이트 저장소의 `docs/home-screen.md`를 따라요.


## Tailscale 직접 연결 — 2026-12-09

사용자가 Vercel 이전을 검토하다가, 서버를 따로 두지 않고 Mac에 Tailscale로 바로 붙는 방식을 골랐다("어차피 서버 안올려도되잖아"). Vercel Hobby는 브리지의 상시 연결과 매분 전체 조회 때문에 무료 한도를 넘는다고 추정했다. 같은 PWA를 Mac이 직접 띄우고, Sites는 Mac이 꺼져 있을 때 볼 마지막 동기화본으로 그대로 둔다.

```
휴대폰(Tailscale) → tailscale serve(HTTPS, Tailscale-User-Login) → 게이트웨이 127.0.0.1:4330
  → 빌드된 Worker(Miniflare, D1·R2를 user-data에 저장) 127.0.0.1:4331 ← bridge.mjs(loopback, 브리지 키)
```

- **실행**: `npm run build:site` 후 `npm --prefix apps/mobile-briefing run tailnet`. 상태는 `~/Library/Application Support/Reels Dashboard/tailnet-briefing/`(`config.json`, `bridge.key`, `state/`, 브리지 폴더 `bridge/`)에 둔다. 위치는 `REELS_TAILNET_DIR`로 바꾼다. 처음 실행하면 이 Mac의 Tailscale 로그인을 `owners`로 적는다. 지시 실행 스위치는 Sites 브리지의 `instructions.json`을 한 번 복사해 시작한다.
- **브리지**: 호스트가 `bridge.mjs`를 자식으로 띄운다(`REELS_BRIDGE_URL`=loopback Worker). Sites로 동기화하는 기존 브리지 LaunchAgent는 그대로 두고, 두 브리지가 각자의 사이트를 맡는다.
- **권한**: 게이트웨이만 브라우저를 받는다. 클라이언트가 보낸 `oai-*`·`tailscale-*`·브리지 키 헤더를 지우고, `tailscale serve`가 붙인 `Tailscale-User-Login`이 `owners`에 있으면 전체, `viewers`에 있으면 GET·HEAD만 허용한다. 그 밖은 403, `/api/bridge/*`는 404다. 다른 사람은 tailnet 사용자로 초대하지 않고 이 Mac만 공유해(Share) `viewers`·`owners`에 로그인을 적는다. 사용자 초대는 기본 ACL이 전체 허용이라 다른 기기까지 열린다.
- **HTTPS**: Worker는 `http://<Host>`로 요청을 본다. 게이트웨이는 `https://<Host>` Origin만 `http://<Host>`로 바꿔 사이트의 같은 출처 쓰기 검사를 그대로 통과시키고, 다른 Origin은 손대지 않아 `CROSS_SITE`로 막힌다. 이 주소를 쓰려면 tailnet 관리 콘솔에서 HTTPS 인증서를 켜고 `tailscale serve --bg --https=443 http://127.0.0.1:4330`을 한 번 등록한다(설정은 tailscaled에 남는다).
- **상주**: 사용자 LaunchAgent `com.rosy.reels-tailnet-briefing`이 main 폴더의 `apps/mobile-briefing/scripts/tailnet-host.mjs`를 `RunAtLoad`·`KeepAlive`로 실행한다. main에 머지한 뒤에는 main 폴더에서 `npm run build:site`를 다시 하고 LaunchAgent를 `kickstart -k`한다.
- **검증**: `npm --prefix apps/mobile-briefing run test:tailnet`(헤더·역할 규칙). 2026-12-09 로컬에서 익명·목록 밖 403, 보기 전용 쓰기 403, `/api/bridge` 404, 브리지 동기화(콘텐츠 119·자료 1,256), 서빙 Origin 쓰기 통과·다른 Origin `CROSS_SITE`, 호스트 종료 시 자식 브리지 정리를 확인했다.
- **한계**: Mac이 꺼지거나 잠들면 이 주소는 안 열린다(그때는 Sites). 휴대폰의 Tailscale VPN이 켜져 있어야 하고(VPN On Demand 권장), `viewers`에게도 「지시하기」 버튼은 보이지만 보내기는 게이트웨이가 막는다.

## 데스크톱 첫 화면 UX 동기화 — 2026-11-17

사용자 요청으로 모바일 모니터링도 작업 중심 첫 화면으로 맞췄다. 소개 문구를 줄이고 진행 중·검토 대기·완료 요약, 이번/다음 주 채널 목표, 영상 2주 예약 현황, 퇴근 후 오늘 볼 1개를 표시한다. 콘텐츠 보드에는 진행 중 기본 보기, 채널·종류 필터, 사용자 작업 순서·날짜·제목 정렬, 목록/카드 전환과 채널별 임시저장·예약·게시 상태를 추가했다.

동기화가 예전 단계/문안/자료 필드만 보내고 사이트의 strict 스키마가 `done`을 거부하던 문제를 고쳤다. 브리지는 `scripts/mobile-briefing/monitor.ts`에서 데스크톱의 상태·주간 목표·오늘 항목 계산을 재사용하고, 허용된 결과만 서버에 보낸다. 계획/자동 작업 상태 변경도 snapshot 해시에 포함하므로 프로젝트 수정 시각이 같아도 갱신한다. 기존 1분 동기화·30초 화면 갱신과 마지막 완료 snapshot 표시를 유지한다.

검증과 배포 결과는 아래 완료 기록 및 별도 사이트의 `docs/architecture.md`를 따른다. 실제 앱 88개 프로젝트가 새 저장 계약을 통과했다. 실제 iPhone 설치/로그인 지속은 브라우저 에뮬레이션 검증과 구분한다.


완료 확인(2026-11-17): 사이트 소스 `55bec851e145315ec515706e58f401c1b2308111`, 기존 owner-only 배포 성공. 자동 동기화 서비스를 재시작한 뒤 실제 서버에서 프로젝트 88개·연결 자료 745개를 확인했고, 주간 목표·오늘 볼 항목·프로젝트별 종류/순서/채널 상태·게시 문안이 로컬 완료 snapshot과 일치했다. 상태는 진행 중 46·검토 대기 8·채널 남음 3·공개 예약 대기 2·완료 29개다. 390px·1280px headless 브라우저와 타입/빌드/단위/FSD 검사, 기존 문안·지도·PWA 회귀를 통과했다. 검증 영수증은 `artifacts/mobile-bridge/monitor-parity-verification.json`, 화면 근거는 별도 사이트의 `artifacts/monitor`에 보관했다. 실제 모바일 하드웨어의 설치/로그인 지속은 미검증이다.


### 「Linear 사본이 오래됐어요 — 자동 실행 멈춤」 진단 — 2026-11-17

사용자 후속 질문에 대해 21:45 KST의 실제 상태와 tick 코드를 확인했다. Linear 마지막 조회는 18:20:46 KST로 약 205분 전이었고, 최신성 기준 180분을 넘었다. 자동 tick은 30분마다 정상 종료하지만 활성 시간 09:00~18:30 KST 밖에서는 Linear 갱신보다 먼저 반환한다. 실제 최근 tick(21:20)의 결과도 `outside_hours`이며 일시정지는 없다. 모바일 연결과 요약 동기화는 계속되고 있다.

따라서 이 문구는 Linear 서비스 장애를 확인한 결과가 아니라, 야간 조회 중단으로 낡아진 로컬 사본을 freshness 검사에서 표시한 것이다. 화면의 경고는 최근 tick의 시간 외 대기 사유를 구분하지 않아 오해를 부른다. 이 턴은 설명·진단 범위로 운영 시간, 자동 실행, Linear 조회 및 화면 코드는 변경하지 않았다. 이후 개선 시 조회 갱신과 자동 작업 시간의 분리, 시간 외 대기/마지막 조회 시각의 명확한 표시를 검토한다.


### 야간 조회 운영 변경 — 2026-11-17 후속

사용자 요청으로 Linear 조회를 자동 작업 시간에서 분리했다. 기존 30분 tick이 밤에도 사본 나이를 확인하고, 기본 90분 이상 지났으면 모델 없이 Linear 읽기 API로 갱신한다. 모델 작업은 기존 09:00~18:30 KST 안에서만 시작한다. 모바일 브리지는 새 사본을 다음 메타데이터 동기화에 반영하므로, 조회 성공 뒤 오래된 사본 경고가 사라진다. 위 진단의 야간 조회 중단은 변경 전 동작이며 현재 규칙은 이 절과 `docs/autopilot.md`가 정본이다.

운영 검증 완료: 2026-11-17 21:50 KST 야간 tick에서 Linear 사본 갱신 성공(이슈 5개), 모델 호출·새 작업 예약 모두 0건. 21:51에는 실제 모바일 서버의 새 요약을 확인했고 `notice: null`로 오래된 사본 경고가 해소됐다. 기존 30분 LaunchAgent가 새 CLI를 사용한다. 영수증: `artifacts/autopilot/overnight-refresh-20261117.json`, `artifacts/autopilot/overnight-mobile-verification-20261117.json`.


## Sites 지시 기능 — 2026-11-21

휴대폰 Sites에서 보낸 자유 문장 지시를 Mac 브리지가 가져가(claim) 보이는 Paseo 에이전트로 실행하고, 검증한 결과만 Sites로 돌려준다. 이 절은 브리지(Mac) 쪽 구현이다. 사이트 API·D1·화면은 별도 사이트 저장소가 맡고, 둘은 같은 계약(claim·status·heartbeat)을 따른다. 코드: `scripts/mobile-briefing/instructions.ts`(공개 진입점 — 공개 이름을 모두 재수출하는 배럴), 구현은 `scripts/mobile-briefing/instruction-runner/`에 책임별로 나뉜다 — `runner.ts`(실행 루프)·`config.ts`(스위치·설정)·`launcher.ts`(Paseo)·`preamble.ts`·`result.ts`(결과 검증·요약)·`ledger.ts`(원장·잠금)·`api.ts`(사이트)·`screen-lock.ts`·`exec.ts`·`shared.ts`(상수·식별자). `bridge.mjs`가 연결하고, 테스트는 `tests/unit/mobile-bridge-instructions.test.ts`.

누가 지시할 수 있나(2026-11-21 사용자 결정): 사이트에 접근할 수 있는 사람이면 누구나 지시할 수 있다. 별도 소유자 allowlist는 없고, 사이트 접근 정책이 곧 실행 권한이다. 사이트에 다른 사람을 추가하면 그 사람도 이 Mac에서 에이전트를 실행할 수 있다.

### 로컬 스위치와 설정

`<user-data>/mobile-bridge/instructions.json`(`<user-data>` = `~/Library/Application Support/Reels Dashboard`). 파일이 없으면 꺼짐이다. 모르는 키, 형식이 틀린 값, `bypass`·`full-access` 류 mode가 있으면 설정 전체를 꺼짐으로 읽는다(fail closed).

| 키 | 기본값 | 뜻 |
|---|---|---|
| `enabled` | `false` | 로컬 스위치. claim 직전과 launch 직전에 다시 읽는다 |
| `maxActive` | `1` | 동시 실행 한도(0~2). 서버 한도와 작은 쪽이 적용된다 |
| `launcher` | `paseo` | `paseo`가 아니면 실행하지 않는다. Herdr는 구현하지 않았다 |
| `provider`/`model`/`mode` | `claude`/`claude-sonnet-5-5`/`auto` | `paseo run --provider --model --mode`로 넘긴다 |
| `cwd` | `~/Obsidian` | 기본 작업 폴더. 서버가 보낸 값은 cwd에 쓰지 않는다 |
| `preMergeCwd` | `~/side/reels-dashboard` | 끝이 `pre_merge`일 때 `--new-workspace worktree`로 독립 worktree를 만든다. 실패하면 메인 트리에서 대신 실행하지 않고 `failed` |
| `stopAfterMinutes` | `0` | 0이면 오래 걸려도 멈추지 않고 `running`을 유지하며 자리를 계속 차지한다(화면이 `started_at` 경과로 지연 표시). 0보다 크면 그 시간 뒤 `paseo stop` 후 `failed TIMEOUT` |
| `pollSeconds` | `15` | `paseo inspect` 폴링 간격(10~30) |
| `retentionDays` | `7` | 보고까지 끝난 지시 폴더를 지우는 기간 |

### 준비 검사와 heartbeat

브리지는 별도 루프에서 10초마다 검사한다. 미디어 기능(`mediaEnabled`)이 꺼져 있어도 이 루프는 돈다. heartbeat 본문은 `{instructions:{ready, reason?}}`이다.

1. 스위치·설정 → 아니면 `disabled`. 꺼져 있고 원장에 남은 일이 없으면 Paseo를 부르지도 않는다.
2. 화면 잠김 → `locked`(claim하지 않음).
3. `paseo status --json`이 `localDaemon: running`, `connectedDaemon: reachable`(1회 재시도) → 아니면 `launcher_down`.
4. 남은 자리 > 0 → 아니면 `busy`. 다른 브리지 프로세스가 원장 잠금(`instructions/.dispatch.lock`)을 쥐고 있어도 `busy`.

준비되면 `POST /api/bridge/instructions/claim {capacity: 남은 자리}`.

**잠김 판정.** 본문 없이 로컬에서 `/usr/sbin/ioreg -n Root -d1 -a`를 읽고 `plutil -extract`로 `IOConsoleUsers`·`IOConsoleLocked`만 꺼낸다. 현재 uid의 세션이 없거나, 콘솔에 있지 않거나(사용자 전환), 로그인이 끝나지 않았거나, `CGSSessionScreenIsLocked`가 true거나, `IOConsoleLocked`가 true면 잠김이다. 명령 실패·파싱 실패처럼 **판정을 못 하면 잠김으로 본다**(claim하지 않고 `locked`). 2026-11-21에 잠기지 않은 상태에서 `unlocked` 판정을 확인했다. 실제 잠금 상태의 값은 실기에서 확인하지 않았다.

### 한 번만 실행

1. claim 직후 `<user-data>/mobile-bridge/instructions/<id>/state.json`(폴더 0700, 파일 0600, 임시 파일→rename)을 먼저 쓴다. 이 기록이 실패하면 실행하지 않고 `failed`.
2. 본문은 `instruction.md`(0600)에만 쓴다. `paseo run` 인자에는 고정 머리말과 파일 경로만 들어간다. 로그에는 `instruction <id> <코드>`만 남는다.
3. `phase: launching`을 기록한 뒤 `paseo run --no-wait --json --title sites-<id 앞 8자> --label source=sites --label instruction=<id>`. agent id를 기록하고 `running`을 보고한다.
4. 자리는 원장 기준으로 센다. agent id가 있는 지시는 `inspect`가 끝남(대기 중인 권한 요청 없이 `idle`·`closed`·`error` 또는 보관됨)을 보일 때까지 자리를 차지한다. 확인이 안 되는 동안에도 차지한다. 권한 대기로 `needs_user`를 보고한 뒤, TIMEOUT 뒤, 사이트가 claim 유실로 `running` 보고를 거절한 뒤에도 에이전트를 계속 확인하며, 끝난 것을 본 다음에야 다음 지시를 가져간다.
   - 상태 보고의 409는 응답 본문의 현재 `status`·`error_code`로 나눈다. 사이트가 이미 보낸 상태(`running`이면 그 뒤 상태도)를 갖고 있으면 앞선 보고가 반영되고 응답만 유실된 것으로 보고 성공 처리한다(`REPORT_ACKED`, 최종 보고도 같다). `failed` + `CLAIM_LOST`면 claim 유실(`CLAIM_LOST`), 그 밖과 본문에 상태가 없는 409는 거절이다. claim 유실·거절된 지시는 원장에 `rejected`로 남기고 최종 결과는 보내지 않는다. 에이전트 추적과 자리 점유는 그대로다.
5. dispatch 잠금(`instructions/.dispatch.lock`, `<pid>:<uuid>`)은 매 tick과 claim 직전에 내 토큰인지 다시 확인한다. 죽은 프로세스의 잠금은 별도 O_EXCL `.dispatch.lock.takeover` 파일을 쥔 프로세스 하나만 원자 rename으로 바꿀 수 있다. takeover 파일을 쥔 프로세스가 죽어 그 파일이 남으면 브리지는 자동으로 지우지 않고 `busy`로 멈춘다(로그 `STALE_TAKEOVER`). 정리 방법은 아래 「운영자 정리」.
6. 브리지가 다시 떴을 때 agent id가 없는 기록은 **다시 띄우지 않는다.** `paseo ls -a -g --label instruction=<id>`로 정확히 하나를 찾으면 adopt한다. launch가 응답 없이 실패한 경우도 같은 label 조회로 먼저 adopt를 시도한다. adopt하지 못하면 사이트에는 `failed LAUNCH_FAILED`(고정 요약)를 보내되 원장에서 두 경우를 나눈다.
   - **실행 안 됨 확정**: launch를 시작하기 전(`phase: claimed`)이었거나, label 조회가 성공했고 세션이 0개. 자리를 바로 푼다.
   - **불확실**(`launchUncertain`): 조회가 실패했거나 세션이 둘 이상. agent id가 없어도 자리를 계속 차지하고 보관 기간 정리에서도 빠진다. 매 tick label을 다시 조회해 정확히 하나가 보이면 adopt하고 그 에이전트가 끝날 때까지 추적한 뒤 자리를 푼다. 사이트에는 더 보고하지 않는다.

### 운영자 정리

- **불확실한 launch가 자리를 잡고 있을 때**(heartbeat `busy`, 로그 `LAUNCH_UNCERTAIN`): `paseo ls -a -g --label instruction=<id>`로 그 지시의 세션이 없거나 이미 끝났음을 확인한다(둘 이상이면 Paseo에서 정리·보관). 그다음 `<user-data>/mobile-bridge/instructions/<id>/` 폴더를 지우거나 다른 곳으로 옮긴다. 브리지는 다음 tick에 원장을 다시 읽어 자리를 푼다(브리지가 돌고 있어도 된다).
- **`STALE_TAKEOVER`**: `pgrep -fl mobile-briefing/bridge.mjs`로 브리지 프로세스를 확인하고, `<user-data>/mobile-bridge/instructions/.dispatch.lock.takeover` 안의 pid가 살아 있지 않음을 확인한 뒤 그 파일만 지운다. 다음 tick에 잠금 회수가 다시 시도된다.

### 결과 회수

`paseo inspect --json`의 `Status`·`PendingPermissions`와 검증된 `result.json`의 교집합으로 정한다.

- 권한 요청이 걸려 있으면 자동 허용하지 않고 `needs_user`(질문: Paseo 세션에서 권한 요청 확인).
- idle인데 결과 파일이 없으면 30초 기다린 뒤 `paseo send --prompt-file`로 형식 재요청을 **한 번** 보낸다. 그래도 없으면 `failed RESULT_MISSING`. 형식 오류는 `RESULT_INVALID`, 결과 없이 `error` 상태면 `AGENT_FAILED`.
- 결과 파일은 연 뒤에 폴더가 여전히 진짜 폴더(링크 아님, 같은 realpath)인지와 열린 파일의 dev/ino가 지금 그 경로의 파일과 같은지 다시 확인한다. 에이전트가 같은 uid로 돌기 때문에 이 검사는 브리지가 엉뚱한 파일을 읽어 올리는 것을 막을 뿐이고, 요약 내용 자체는 원래 에이전트가 정한다.
- 스키마(strict, 16 KiB 이하, symlink·폴더 이탈·FIFO 거부, UTF-8): `{schemaVersion:1, instructionId, attemptId, status:'done'|'needs_user'|'failed', summaryLines:[1~10줄, 줄당 200자], question?(needs_user일 때만·필수, 500자), verification:'passed'|'failed'|'not_run'}`. `attemptId`는 claim마다 브리지가 새로 만든다.
- 요약 각 줄에 제어·서식 문자, POSIX·home·file URI·Windows·UNC 경로, 토큰 모양(`sk-`, `ghp_`, JWT, `token:` 류, 32자 이상 연속 영숫자)이 보이면 그 줄을 "(경로·민감 문자열이 있어 가렸어요)"로 바꾼다. 의심스러운 질문은 "Paseo 세션 …에서 질문을 확인해 주세요."로 바꾼다. 요약 끝 줄은 `검증: 통과|실패|하지 않음`이고 에이전트 줄은 최대 9줄까지 쓴다.
- Sites로 가는 것: 상태, 요약, 질문, 세션 이름(`sites-<id 앞 8자>`), 오류 코드. agent id·cwd·경로·로그·에이전트 출력은 보내지 않는다.
- 상태 업로드가 네트워크·5xx·429로 실패하면 같은 결과만 다음 tick에 다시 보낸다. 409는 위 「한 번만 실행」 4번 규칙으로 나누고, 400·404는 서버가 거절한 것으로 보고 기록만 한다. 실행은 다시 하지 않는다.

### 자격과 로컬 E2E

운영은 기존과 같이 Keychain에서 URL·키를 읽는다. 테스트·로컬 E2E는 `REELS_BRIDGE_URL`(https, 또는 loopback http) + `REELS_BRIDGE_KEY_FILE`(0600 일반 파일)로 주입하고, `REELS_BRIDGE_DATA_DIR`로 user-data 위치를 바꿀 수 있다. Paseo CLI에는 `PATH`·`LANG`·`HOME`·`USER`·`LOGNAME`·`TMPDIR`만 넘기고 `--env`는 쓰지 않는다.

사이트 로컬 dev와 가짜 실행기로 왕복(실제 Paseo 기동 없음, 임시 폴더만 사용):

```sh
REELS_BRIDGE_URL=http://127.0.0.1:<port> REELS_BRIDGE_KEY_FILE=<0600 키 파일> \
  node --import tsx scripts/mobile-briefing/instructions-e2e.ts 90
```

지시 본문에 `[fake:needs_user]`·`[fake:failed]`·`[fake:missing]` 등을 넣으면 가짜 에이전트의 결과를 고를 수 있다(기본 done).

### 로컬 왕복 확인 — 2026-11-21

로컬 사이트 dev(loopback)와 임시 user-data로 확인했다. 운영 Keychain·Sites·LaunchAgent는 쓰지 않았다.

- 가짜 실행기(`instructions-e2e.ts`): 사이트 API로 만든 지시 2건이 claim → running → done / needs_user로 끝나고, 사이트 목록에 상태·요약·질문·세션 이름이 표시됐다.
- 실제 `bridge.mjs` + 실제 Paseo, 읽기 전용 지시 1건: `--mode auto`와 `claude-sonnet-5-5`가 그대로 적용됐다(`inspect`의 `Mode: auto`). 세션 제목은 `sites-<id 앞 8자>`. 권한 요청 없이 cwd 밖 결과 폴더의 `instruction.md`를 읽고 `result.json`을 썼다. 재요청 없이 약 40초 만에 `done`. 관측한 `inspect` 상태 이름은 `running`, `idle`이고 보관 처리 뒤에는 `closed`였다. 작업 폴더에는 변경이 없었다.

### 남은 확인

- `--new-workspace worktree`(`pre_merge`) 실제 생성, LaunchAgent로 띄운 브리지에서의 실행.
- 잠긴 Mac에서의 `ioreg` 값 실측.
- 응답 유실 뒤 label 조회도 실패한 경우는 계약상 코드가 없어 `LAUNCH_FAILED`로 보낸다(요약에 "실행 여부를 확인하지 못했어요"). 별도 `LAUNCH_UNCERTAIN` 코드는 계약 변경이 필요하다.
- 본문은 `instruction.md`와 Paseo·provider의 세션 기록에도 남는다(브리지 로그·argv·Sites 결과에는 없음).

## 소스 보드

카드 하나에 순위별 소재 최대 40개를 저장한다. 모바일 첫 화면의 **소스 보드**에서 카드를 열거나 콘텐츠 상세에서 소재를 펼치면 촬영 상황과 Instagram 레퍼런스(최대 3개)를 볼 수 있다. 계약은 [source-board.ts](../src/domain/content/source-board.ts)에 있고, 브리지가 보드가 있는 카드만 `monitor.sourceBoards[]`에 담는다.

`reels get-source-board --project-id <카드 ID>`가 돌려준 `data.updatedAt`을 쓰기 요청의 `expectedUpdatedAt`으로 넣는다. `reels set-source-board --input-file <요청.json>`은 `{projectId, expectedUpdatedAt, board}`를 받는다. `board: null`이면 삭제한다. MCP 이름은 `reels_get_source_board`와 `reels_set_source_board`다. 보드에 로컬 경로·파일명·인증정보를 적지 않는다.

### 스냅샷 일관성

블로그 워크플로, 수동 카드 단계·할 일, 채널 발행 상태는 같은 카드 ID에 연결되지만 별개다. 공용 계약의 워크플로 상태는 상태·대기 분류·갱신 시각만 허용한다. 원고, 메모, 작업 경로, 실행 ID·오류 원문은 보내지 않는다. 사이트가 v2를 알리면 브리지는 워크플로를 구조화해서 보내고, v1 사이트에서는 기존 문구만 사용한다. v2 사이트는 기존 v1 전송도 받는다.

동기화는 새 데이터 전체를 검증·저장한 뒤 이전 버전이 바뀌지 않은 경우에만 읽기 포인터를 한 번 넘긴다. 이전 버전 충돌은 다음 정상 읽기·전송에서 해결하며, 같은 스냅샷 재전송은 새 버전을 만들지 않는다. 한 화면은 한 버전의 카드·자료를 읽는다. Mac에 접속된 것과 현재 데이터가 사이트에 반영된 것은 별개이며, 브리지는 서버의 반영 버전을 확인한 뒤에만 새 자료 조회 목록을 적용한다. 앱을 읽지 못했을 때 저장해둔 과거 스냅샷을 다시 올리지 않는다.

릴리스 순서: 사이트 DB의 0006 추가 마이그레이션 → 사이트 Worker → Mac 브리지. 이전 Worker는 기존 전송 계약을 계속 사용한다. 상태 확인에는 워크플로 내용이나 원고가 아닌 스냅샷 확인값만 사용한다.

## 모바일 블로그 원고 읽기

홈과 블로그 카드의 ‘블로그 원고 보기’에서 /blog 를 연다. /blog?content= 에 기존 카드 ID를 URL 인코딩해 넣으면 바로 읽는다. 목록은 미발행을 먼저 보여 주고 /blog?tab=published 에서 발행본을 연다. Dashboard의 블로그 공개 상태로 탭을 나누며 파일 위치로 추정하지 않는다. 탭 숫자는 읽을 수 있는 원고 수다. 원고 대기 카드는 별도로 표시한다. 경험 쓰기와 수정은 미발행에서만 제공한다. 상세에서 원래 탭으로 돌아간다. 본문 사진은 정지 미리보기로 표시한다. 모바일 화면은 읽기 전용이다.

BLOG_ROOT는 작업 폴더의 side/blog 또는 그 아래 한 단계의 프로젝트 폴더다. 원고가 하나도 열리지 않으면 기존 모바일 목록을 유지한다. 폴더를 옮긴 뒤에는 승인된 파일 목록에 새 경로가 반영됐는지 먼저 확인한다.

Mac에서 Python 3.10 이상과 Pillow로 scripts/mobile-briefing/blog-reader-sync.py --root BLOG_ROOT --origin SITE_ORIGIN --helper KEYCHAIN_HELPER 를 실행한다. 기본 브리지의 승인된 registry.json 및 LaunchAgent와 Keychain을 사용한다. 별도 사용자 LaunchAgent가 5분마다 호출하며 앱 저장소에 운영 설정이나 개인 파일을 넣지 않는다. 원고 우선, 없으면 긴 초안, 둘 다 없으면 카드만 표시한다. 본문 이미지는 크기를 줄이고 EXIF를 제거한다. 글과 이미지 변경분을 올린 뒤 다시 읽어 확인하고 목록을 조건부 교체한다. --verify 는 기존 원고까지 다시 대조한다. 동기화 실패 시 기존 목록을 유지한다. 게시 작업과 기억 메모를 변경하지 않는다.

사이트 빌드 후 node scripts/check-blog-reader.mjs 로 로그인 검사, 읽기, 쓰기 권한 분리와 목록 갱신 충돌을 확인한다.

## 모바일·GPT 채팅 원고 수정 — 2026-12-22

휴대폰의 `/blog/edit`이나 GPT 채팅(`/api/mcp`)이 문단 하나를 바꾸는 제안을 사이트에 넣으면, Mac 브리지가 가져와 정본 `article.markup.md`에 반영하고 새 문단 목록을 다시 올린다. 정본은 Mac 파일 하나다. 사이트는 대기 중인 제안과 Mac이 마지막으로 올린 문단 목록만 가진다. 위 「모바일 블로그 원고 읽기」의 읽기 사본과는 별개다.

코드: 사이트 `apps/mobile-briefing/lib/canon-edits.mts`·`canon-edits-mcp.mts`, Mac 적용 `src/backend/blog/remote-edit.ts`, 실행 루프 `scripts/mobile-briefing/blog-edits.ts`(`bridge.mjs`가 별도 루프로 부른다).

### 흐름

1. 브리지가 10초마다 발행 전이고 원고가 연결된 블로그 카드의 문단 목록을 만들어 `{contentId, revision}`만 `POST /api/bridge/blog-edits/sync`로 보낸다. 사이트가 요청한 글만 `PUT /api/bridge/blog-edits/outline`으로 올린다. 로컬 경로나 주석이 보이는 글은 올리지 않는다. 앱이 꺼져 있어도 프로필 저장소와 원고 파일을 직접 읽어 동작한다.
2. `sync` 응답에 실려 온 대기 제안을 오래된 것부터 반영한다. 지금 문단이 제안의 `before`와 글자 단위로 같을 때만 데스크톱 편집기와 같은 `MarkupStore.save`로 저장한다. 다르면 쓰지 않고 `conflict`로 보고한다. 바뀌지 않은 단어의 강조는 남고, 빈 줄은 새 문단이 된다.
3. 결과를 `<브리지 폴더>/blog-edits/<제안 id>.json`(0600, 본문 없음)에 먼저 쓰고 보고한다. 보고가 실패하면 다음 틱에 원고를 건드리지 않고 같은 결과만 다시 보낸다. 사이트에서 이미 취소한 제안도 Mac이 반영했으면 `applied`로 보고한다. 정본 잠금(`BUSY`)은 보고하지 않고 다시 하며, 그 밖의 실패는 3번째에 `APPLY_FAILED`로 끝낸다.
4. 반영이 있으면 같은 틱에 새 문단 목록을 올린다. 읽기 화면(`/blog`)은 기존 5분 주기로 따라오고, 스위치에 `readerSyncLabel`이 있으면 그 LaunchAgent를 바로 깨운다.

Mac이 꺼져 있으면 제안은 사이트에 만료 없이 남았다가 브리지가 다시 돌 때 반영된다. 원고 이력(`.history/<파일>/content-evals/transactions/`)의 `context.origin`에 `mobile:<제안 id>` 또는 `chat:<제안 id>`가 남는다. 로그에는 카드·제안 id와 상태 코드만 있다.

이어지는 문제는 생겼을 때와 풀렸을 때(`RECOVERED`)만 한 번씩 로그에 남는다. `sync` 본문이 사이트 한도 64KiB나 300편을 넘으면 카드 순서대로 들어가는 만큼만 보내고 `blog sync list OVER_LIMIT <빠진 수> left out`을 남긴다. 빠진 글은 휴대폰 수정 목록에 나오지 않는다. `Blog edit projects unavailable (ERR_MODULE_NOT_FOUND)`는 브리지가 떠 있는 동안 main 폴더의 소스가 옮겨졌다는 뜻이니 브리지를 다시 띄운다(2026-12-26: 15:32 파일 이동 릴리스 뒤 재시작하지 않아 다음 날 01:11 재시작까지 동기화가 멈췄다).

### 켜는 값

| 위치 | 값 | 뜻 |
|---|---|---|
| 사이트 | `BLOG_EDITS_ENABLED` | `"true"`일 때만 제안을 받고 브리지 `sync`가 동작한다 |
| 사이트 | `BLOG_EDIT_CHAT_KEY` | 32자 이상이면 `/api/mcp`가 열린다. 없으면 404. 채팅 연결 방식을 정하기 전에는 비워 둔다 |
| Mac | `<브리지 폴더>/blog-edits.json` | `{"enabled": true, "readerSyncLabel": "<LaunchAgent 이름>"}`. `readerSyncLabel`은 선택. 파일이 없거나 모르는 키·틀린 형식이면 꺼짐 |

기본 브리지 폴더는 `<user-data>/mobile-bridge`이고, Tailscale 브리지는 `tailnet-briefing/bridge/`에 스위치를 따로 둔다. 앱 프로필 위치는 `REELS_USER_DATA`로 바꾼다.

릴리스 순서: 사이트 DB의 0008 추가 마이그레이션 → 사이트 Worker → Mac 브리지. 옛 사이트는 `sync`에 404로 답하고 브리지는 그 틱을 그냥 끝낸다.

### 검증

```sh
sh scripts/test-unit.sh tests/unit/blog-remote-edit.test.ts tests/unit/mobile-bridge-blog-edits.test.ts
npm --prefix apps/mobile-briefing run test:blog-edits
npm --prefix apps/mobile-briefing run dev -- --port 5227   # 다른 터미널. 아래 두 검사가 쓴다
npm --prefix apps/mobile-briefing run test:blog-edits-ui   # 390px 화면, API는 흉내
# 로컬 왕복: 실제 API와 실행 루프, 임시 원고만 쓴다
REELS_BRIDGE_URL=http://127.0.0.1:5227 REELS_BRIDGE_KEY_FILE=<0600 키 파일> \
  node --import tsx scripts/mobile-briefing/blog-edits-e2e.ts [검사 뒤 계속 돌 초]
```

로컬 왕복 준비: `apps/mobile-briefing/.dev.vars`(git 제외)에 `BLOG_EDITS_ENABLED=true`와 `BRIDGE_SECRET=<키 파일과 같은 임시 값>`을 두고, 로컬 D1(`.wrangler/state`)에 `drizzle/*.sql`을 순서대로 적용한다. 테이블이 없으면 `REQUEST_FAILED` 500이 난다. 로그인은 dev 서버의 로컬 로그인을 쓴다.

로컬 왕복은 그 사이트의 문단 목록을 시험용 하나로 바꾸므로 실제 브리지가 쓰는 사이트에 돌리지 않는다.

### 남은 확인

- LaunchAgent로 뜬 브리지에서 스위치를 켠 왕복과 `readerSyncLabel`의 `launchctl kickstart`.
- 실제 프로필에서 `readEditableProjects`가 읽기만 하는지와 앱 실행 중에 함께 읽는 경우. 저장소를 여는 것만으로 스키마 갱신이 돌 수 있다(`UnifiedStore`).
- 배포한 Sites에서 `/api/mcp`가 우회 토큰(`OAI-Sites-Authorization`)과 채팅 키(`Authorization`)로 닿는지.
- Tailscale 브리지 폴더에 스위치를 둔 왕복.

## 사진 초안과 경험 입력 · 2026-12-20

/recall은 기존 사이트의 로그인과 접근 범위를 따른다. 운영 설정과 촬영분은 소스 저장소에 두지 않는다.

- **기억 메모를 기다리는 글 전부를 올린다(2026-12-26).** 브리지 데이터 폴더에 `recall.json`이 있으면 켜진다(파일 내용은 읽지 않는다). 브리지는 약 12초마다 워크플로 서버의 run 목록에서 기억 메모 단계(`isMarkdownRecall`)에 있는 run을 카드마다 하나씩 골라(`src/domain/content/recall-runs.ts`, 앱의 「기억 메모 대기」 목록과 같은 규칙) 각각 동기화한다. 이전에는 `recall.json`에 적은 한 편만 올라가서 나머지 글은 휴대폰에서 보이지 않았다.
- 사이트는 run마다 `recall/v2/<runId>/state.json`과 `draft.json`을 R2에 둔다. `GET /api/recall`은 열린 글 목록(제목·카드 ID·메모 글자 수·반영 대기 여부, 메모 본문 없음)을, `/api/recall/<runId>`와 `/draft`는 글 하나를 돌려준다. 홈의 「내가 할 일 → 경험 쓰기」, `/recall` 목록, `/blog` 목록의 「경험 쓰기」 상태, 카드 상세가 이 목록을 쓴다.
- Mac이 recall-read 및 등록된 recall-image를 읽고 내부 메모 구분선 앞 본문과 사진을 보낸다. 초안 본문이 바뀌면 다음 주기에 다시 올린다. run이 기억 메모 단계를 떠나면 브리지가 사이트에서 그 글을 지운다. 휴대폰이 보낸 메모를 Mac이 아직 가져가지 못한 글은 지우지 않는다.
- 휴대폰의 경험 쓰기는 같은 출처에서만 저장하며, 사이트는 글마다 미반영 메모 한 건을 보관한다. Mac은 recall-append로 기존 메모 뒤에 붙인다. 충돌 시 최신 버전에서 다시 추가하고 이미 반영한 메모는 재사용한다. 저장과 제출은 별개다. 서버 응답이 끊긴 뒤에도 기록을 덮어쓰지 않도록 R2 조건부 쓰기를 쓴다.
- 12월 20일 기존 소켓에서 요청 오류가 반복돼 브리지 재연결로 복구했다. 5xx 응답 시 소켓을 폐기하고 HTTPS로 재시도한다. Worker 최초 오류의 내부 원인은 로그에서 확인되지 않았다.
- 릴리스 순서: 사이트 Worker → Mac 브리지 재시작. 옛 브리지는 새 사이트에서 동기화가 실패한 채 기다리고(메모는 양쪽에 남는다), 옛 사이트의 `recall/v1` 객체는 더 읽지 않는다.
- 확인 명령은 저장소 루트의 `npm test -- tests/unit/bridge-control-socket.test.ts tests/unit/bridge-recall.test.ts` 및 사이트 빌드 후 `node scripts/check-recall.mjs`. 합성 테스트에서 인증·다른 출처 거부, 중복·충돌, 대용량 본문, 여러 글 목록과 삭제, Worker → 브리지 → Markdown → 재조회를 검증했다. 실물 휴대폰 검증은 별도다.

### 첫 화면과 색 · 2026-12-26

사용자 지시(「모바일에서 할 수 있는 거는 경험 넣는 거랑 마지막 디테일 잡는 거」, 「맥 연결됨도 좀 더 다른 데」, 「색깔도 통일성이 없고」)로 첫 화면을 바꿨다. 맨 위는 「내가 할 일」(경험 쓰기 목록, 블로그 원고 보기)이고 제작 현황은 그 아래다. Mac 연결 상태는 상단의 새로고침 칩 하나로 줄였고 동기화 시각은 맨 아래에 있다. 스노우볼 전략은 맨 아래 「더 보기」에 설명과 함께 둔다. 색은 `globals.css` 끝의 토큰(중립 바탕, 강조 `--rose` 하나, 완료 `--ok`, 대기 `--wait`)만 쓰고 글꼴은 시스템 글꼴이다. 휴대폰 폭의 글자는 12px 아래로 내리지 않는다.

### 블로그 화면은 앱과 사이트가 같은 코드로 그린다

글을 화면으로 만드는 곳은 `src/domain/blog/blog-page.ts` 하나다. 앱의 편집 창, 앱의 문서 뷰어, 모바일 사이트가 모두 이것을 쓴다. 카드별로 렌더 방식을 고르는 옵션은 없다(2026-12-26 사용자 지시: 「애초에 코드 분기를 치지말고」).

- `blogPage`가 레이아웃 CSS, 페이지 여백, 제목, 본문을 합친다. 편집 창은 여기에 편집 도구 CSS(`EDITOR_FRAME_CSS`)만 더한다. 글의 모양을 바꾸는 규칙은 편집 CSS나 사이트 CSS에 넣지 않는다.
- 레이아웃은 `src/backend/blog/blog-page-styles.ts`가 고른다. 글의 `publishing/smarteditor-draft-layout.html`, 없으면 참조 프로필의 틀, 그것도 없으면 기본 스타일 순서다.
- 문서 뷰어와 사이트는 `packages/briefing/BlogBody.tsx`로 표시한다. 사이트는 Mac이 만든 페이지를 받고 원고 형식을 해석하지 않는다.
- 긴 초안(`drafts/long.markup.md`)은 동기화 때 blog-markup으로 바꿔 같은 렌더러로 보낸다.
- 사진은 EXIF를 뺀 축소본이다. GIF는 정지본을 먼저 보여 주고 움직이는 WebP를 이어서 받는다. 동영상은 포스터만 보인다. 스티커는 앱과 같은 자리 표시다.

Mac에서 렌더러와 동기화 스크립트를 같은 폴더에 준비한다. LaunchAgent에서도 쓰도록 Node는 절대 경로로 넘긴다.

```sh
node_modules/.bin/esbuild scripts/mobile-briefing/blog-preview.ts --platform=node --bundle --outfile=artifacts/blog-preview.cjs
cp scripts/mobile-briefing/blog-reader-sync.py artifacts/
node scripts/mobile-briefing/check-blog-preview.mjs
node --import tsx scripts/mobile-briefing/check-blog-parity.ts "$BLOG_ROOT"/research/*/article.markup.md
python3 artifacts/blog-reader-sync.py --root "$BLOG_ROOT" --origin "$SITE_ORIGIN" --helper "$KEYCHAIN_HELPER" --node "$(command -v node)" --verify
```

`check-blog-parity.ts`는 편집 창과 사이트 페이지를 390px·1280px에 띄워 요소마다 글꼴·크기·색·정렬·여백·폭을 대조한다. 렌더러나 레이아웃 CSS를 바꾸면 실제 원고로 돌린다. 렌더러를 바꾼 릴리스는 사이트를 먼저 배포하고 `blog-preview.cjs`와 `blog-reader-sync.py`를 브리지 폴더에 함께 교체한다.
