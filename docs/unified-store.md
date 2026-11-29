# 통합 저장소 (`reels.sqlite`)

콘텐츠 카드, 카드의 채널별 산출물(output), 워크플로 run 기록, 입력 폼, 블로그 레퍼런스 폴더를 앱·MCP·CLI·모바일 브리지·autopilot·워크플로 서버가 함께 쓰는 **SQLite 파일 하나**에 둔다. 이 문서가 설계 정본이다. 구현은 `src/shared/lib/store/`, 파생 규칙은 `src/shared/project-progress.ts`, 마이그레이터는 `src/app/cli/store-migrate.ts`(`reels store`).

## 왜

카드(`dashboard.json`)와 블로그 작업 진행(`runs.sqlite`·`checkpoints.sqlite`)이 서로 다른 곳에 있고 이어지지 않았다. blog-v3 run이 긴 초안을 끝내고 recall 입력을 기다려도 같은 카드는 stage `idea`, nextAction은 첫 단계 그대로였다. 블로그 탭은 원고 frontmatter(`markup: 1`)로만 프로젝트를 골라서 원고가 아직 없는 recall 단계 글은 블로그 탭에도 대시보드에도 보이지 않고 워크플로 탭에만 보였다. run의 `projectId`는 검사 없는 자유 입력이었다.

[production-projects.md](production-projects.md)의 "카드 하나 = 제작 프로젝트, 채널별 산출물, projectId가 모든 화면·MCP·세션의 공용 키"를 저장소 수준에서 구현한다.

## 결정

| 항목 | 결정 | 근거 |
|---|---|---|
| 형식 | SQLite 파일 하나 | 카드·output·run·폼을 외래 키로 묶고(존재 검사, 삭제 시 처리), 여러 프로세스가 트랜잭션으로 같이 쓴다. JSON 파일 여러 개로는 "run은 있는 카드에만"을 원자적으로 지킬 수 없다. |
| 드라이버 | Node 내장 `node:sqlite`(`DatabaseSync`) | 워크플로 런타임(`runs.sqlite`, `sqlite-checkpointer.ts`)과 scheduler·notes가 이미 쓴다. Electron main과 일반 Node가 같은 코드로 열고, better-sqlite3 같은 ABI 묶인 네이티브 모듈이 없다. `src/shared/lib/store/sqlite.ts`가 처음 쓸 때 불러오며 Node 22의 SQLite ExperimentalWarning 한 줄만 감춘다(CLI·브리지 stderr 오염 방지). outreach는 bun 파이프라인이라 `bun:sqlite`를 그대로 둔다. |
| 위치 | `<앱 프로필>/reels.sqlite` (앱 userData, 기본 `~/Library/Application Support/Reels Dashboard`, `REELS_USER_DATA`로 바꿈) | CLI(`profileRoot`), autopilot, report, 모바일 브리지(`mobile-bridge/`의 상위), MCP(앱 안)가 이미 이 폴더를 프로필로 쓴다. 워크플로 서버만 `~/.local/share/reels-dashboard/workflows`를 썼으므로 서버에 `profile`을 넘긴다(앱 내장: `app.getPath("userData")`, 단독 `npm run workflow serve`: `REELS_USER_DATA` 또는 기본 프로필). 워크플로 엔진 상태(checkpoint)는 그 폴더에 남는다(아래). |
| 동시 접근 | WAL, `busy_timeout=5000`, `foreign_keys=ON`, 쓰기는 짧은 `BEGIN IMMEDIATE` 하나 | 읽기는 막히지 않고, 쓰기는 파일 단위로 직렬화된다. 트랜잭션 안에서 await하지 않는다(콜백은 동기). |
| 쓰기 규칙 | 테이블마다 writer 역할 하나(아래 표) | 같은 사실을 두 곳에서 고치지 않는다. |
| 카드 쓰기 경합 | 낙관적: 새로 읽기 → 변경 계산(락 밖) → `BEGIN IMMEDIATE`에서 revision이 같을 때만 커밋. 기대 revision 없이 부른 쓰기는 최대 3번 다시 계산, 있으면 `STALE_DASHBOARD` | 기존 `LocalStore.update` 계약(`expectedUpdatedAt`, `STALE_DASHBOARD`)을 그대로 지킨다. |
| 스키마 버전 | `PRAGMA user_version`. `schema.ts`의 `steps[n]`이 v n→n+1. 발행된 단계는 고치지 않고 덧붙인다. 여는 쪽이 쓰기 락 안에서 버전을 다시 읽고 올린다. 파일이 코드보다 새로우면 `STORE_TOO_NEW`로 읽지도 쓰지도 않는다. | 여러 프로세스가 동시에 열어도 한 번만 올라간다. 구버전 앱이 새 파일을 망가뜨리지 않는다. |
| 전환 방식 | 프로필에 `reels.sqlite`가 **있으면** 모든 경로가 저장소를 쓰고 `dashboard.json`은 다시 읽지도 쓰지도 않는다. **없으면** 지금처럼 JSON. 파일은 `reels store migrate --apply`만 만든다. | 코드 배포와 데이터 전환을 나눈다. 어느 순간에도 정본은 하나다. |

## 엔티티와 스키마 (v1)

```
projects ─┬─< outputs (project_id, channel) ─┬─< workflow_runs (project_id, channel)
          │                                   │        └─ (폼) experience_records.project_id (생성 열)
          └─< blog_references.project_id (선택)
```

| 테이블 | 내용 | 키·제약 |
|---|---|---|
| `meta` | `dashboard_updated_at`(카드 revision), `migration_sources`(마이그레이션 원본 해시) | |
| `projects` | 카드 하나 = 행 하나. `data`는 카드 JSON 전체이고 `publications` 값만 `null`로 바뀐다(키는 남겨 순서·유무 보존). `position`=보드 순서, `kind`·`title`·`stage`·`date`는 질의용 복사 | PK `id` |
| `outputs` | 카드의 채널별 산출물. `publication`은 기존 `Project.publications[]` 항목 그대로(게시 상태), `position`은 그 배열 순서. 게시 기록 없이 run만 있는 output은 `publication=NULL` | PK `(project_id, channel)`, FK→projects `ON DELETE CASCADE ON UPDATE CASCADE`, `publication`과 `position`은 같이 NULL |
| `workflow_runs` | run의 공개 기록: 제목, 정의(`builtin:blog-v3`·정의 파일 경로·NULL=구 고정 단계), 정의 제목, 상태, 단계, step id·제목, 대기 사유(`input`·`review`·`task`·`adopt`), 보류 사유, 작업공간, 생성·갱신 시각, `origin`(`runtime`·`migration`) | PK `id`, FK `(project_id, channel)`→outputs `ON DELETE SET NULL ON UPDATE CASCADE` |
| `experience_records` | 입력 폼과 답변(런타임이 `runs.sqlite`에 쓰던 표 그대로). `project_id`는 `json_extract(data,'$.projectId')` 가상 생성 열 | PK `run_id`(폼 id 또는 run id) |
| `blog_references` | 레퍼런스 추출 결과 폴더(이전 `blog-results.json`), 순서 | PK `id`, `project_id` 선택 FK `ON DELETE SET NULL` |

채널(`outputChannels`)은 게시 채널(`instagram`=릴스, `naver-clip`, `blog`, `youtube`)과 `card-news`다. 지금의 워크플로 정의는 모두 블로그 글을 만들므로 run의 채널은 `blog`(`outputChannelOfRun`)다.

### 프로젝트 키 규칙

- **run**: 새 run은 projectId가 **필수**이고 카드가 **있어야** 한다(`PROJECT_REQUIRED`·`PROJECT_NOT_FOUND`). 서버에 profile이 있으면 마이그레이션 전에도 `dashboard.json`으로 검사한다. run의 소유 카드는 저장소에 처음 기록될 때 정해지고 그 뒤 엔진 상태의 projectId가 비어 있어도 바뀌지 않는다. 옮기거나 고치는 길은 `reels store link-run`뿐이다.
- **form**: 실행 전 공유 폼이 있어서 projectId는 선택이다. 적었다면 카드가 있어야 한다. run에 묶인 폼은 run의 카드를 따른다.
- **blog reference**: 선택. 레퍼런스는 다른 사람의 글이라 카드 없이도 의미가 있다. `BlogResults.register(dir, projectId)`로 붙일 수 있다.
- **blog comment** (`blog-comments.json`)와 **outreach** (`outreach.sqlite`): 키를 두지 않는다. 댓글은 게시 URL로, 이웃 활동은 카드와 무관하다(아래 분류).
- 카드를 지우면 그 output도 지워지고 run·레퍼런스는 **연결 해제**(NULL)로 남는다. 카드를 합치면(`production.mergedIds`에 지운 id가 있으면) run·레퍼런스가 남는 카드로 옮겨진다.

## 쓰기 규칙 (테이블별 writer)

| 테이블 | writer | 다른 쪽 |
|---|---|---|
| `projects`, `outputs.publication` | `LocalStore.update`/`save`를 부르는 모든 경로(앱 IPC, MCP 도구, CLI, autopilot, 스크립트) | 읽기만 |
| `outputs`(run용 행), `workflow_runs`, `experience_records` | **워크플로 런타임**(4318 서버 프로세스 하나, `runs.sqlite`의 owner 잠금이 보장) | 읽기만. 예외: `reels store link-run`(사람이 고치는 소유 카드) |
| `blog_references` | 앱(`BlogResults`) | 읽기만 |
| 파일 전체 생성 | `reels store migrate --apply` | 앱·서버가 꺼져 있을 때만 |

### run 기록과 엔진 상태

워크플로 엔진의 재개 상태(LangGraph checkpoint, `runs.sqlite`의 run id 목록·owner·SDK job)는 `REELS_WORKFLOW_DATA`에 그대로 둔다. 그것은 실행 장치의 내부 상태이고 다른 프로그램이 읽지 않는다. `workflow_runs` 행은 run의 **공개 기록**이며 카드·블로그 탭·weekly goals·CLI가 읽는 유일한 곳이다.

- 런타임은 직렬화된 작업(create·submit·restart·stop·폼 적용 등)이 끝날 때마다 그 작업이 건드린 run을 다시 읽어 기록한다(`runtime.ts`의 `publishTouched`). 사실이 같으면 쓰지 않으므로 `updatedAt`은 "run이 움직인 때"다.
- 서버가 시작할 때 모든 run을 다시 기록한다. 기록 직전에 프로세스가 죽어도 다음 시작에서 맞춰진다.
- 소유 카드(`project_id`)는 저장소가 정본이고 엔진 상태로 덮어쓰지 않는다.

## 파생 상태 (카드에 되쓰지 않음)

`src/shared/project-progress.ts`의 순수 함수가 run 기록에서 계산한다. 카드의 `stage`·`nextAction`은 사용자가 정한 값으로 남는다.

- **카드 진행** `projectProgress(runs)`: 열린 run(waiting·blocked) 중 최근 갱신 → 없으면 최근 완료(ready) → 없으면 최근 취소 run 하나. 요약은 `정의 · 단계 · 대기 사유`(예: `블로그 v3 · 기억 되살리기 · 입력 대기`), `runId`, 워크플로 화면 링크 `/?workflow=1&run=<id>`, 열린 run 수. 앱 카드(`ProjectCard`의 "진행 · …" 줄), 블로그 탭 행, MCP `reels_list_projects.projectProgress`·`reels_get_content.progress`, `reels store status`가 이 값을 보여준다. 앱은 IPC `projects:progress`로 받는다.
- **블로그 프로젝트 목록**: 블로그 output이 있는 카드(블로그 게시 기록 또는 블로그 run). 원고(frontmatter `markup: 1`)는 목록에 넣을지가 아니라 **편집기를 열 수 있는지**만 정한다. 원고가 없으면 `manuscript: false`로 목록에 있고 "원고 없음"으로 열기가 막힌다. 마이그레이션 전에는 이전 규칙(원고가 있는 카드) 그대로다.
- **weekly goals의 블로그 final 판정**: 저장소가 있으면 `finishedBlogProjects(runs)`(내장 blog·blog-v3 run이 ready인 카드). 없으면 이전처럼 워크플로 서버 `list`.

## 파일로 남는 것

- **문서 본문**: 글 원고, `STATUS.md`, recall 메모, 리뷰 레이어, 레이아웃 초안(`blog-drafts/`), 미디어는 지금처럼 파일이다. 저장소에는 카드의 `resources[].path`(경로)만 있다. 해시가 필요한 run은 엔진이 `trackedFiles` 해시를 checkpoint에 둔다.
- **JSON export**: 모바일 사이트 스냅샷(`registry.json`·사이트 payload)은 브리지가 MCP `reels_list_projects`의 `dashboard`로 만든다. `dashboard` 모양은 바뀌지 않았으므로 **사이트 스키마 변경·사이트 선배포는 필요 없다**. `public/snapshot.json`(공개 스냅샷 export)도 같은 `Dashboard`에서 만든다. 이들은 저장소에서 만드는 읽기 전용 결과물이고 다시 읽어 들이지 않는다.
- 마이그레이션 뒤 `dashboard.json`·`blog-results.json`은 손대지 않고 그 자리에 남지만 **정본이 아니다**(아무도 읽거나 쓰지 않는다). 백업은 `store-backups/<시각>/`에 따로 있다.

## 프로필 파일 분류

| 파일 | 분류 | 이유 |
|---|---|---|
| `dashboard.json` | **저장소로 이전** (`projects`·`outputs`) | 카드 정본 |
| `blog-projects.json` (11-12 이후 읽지 않음) | 저장소로 이전하지 않음. 마이그레이터가 같은 id 카드에 블로그 output을 만들고, 없는 id는 연결 실패로 보고 | 이미 폐기된 등록부 |
| 워크플로 `runs.sqlite`의 `experience_records` | **저장소로 이전** (`experience_records`) | 폼은 run·카드에 속한다 |
| 워크플로 run (checkpoint 속 run 상태) | **기록을 저장소로** (`workflow_runs`), 엔진 상태는 워크플로 폴더에 | 위 "run 기록과 엔진 상태" |
| `blog-results.json` | **저장소로 이전** (`blog_references`) | 프로젝트와 이어질 수 있는 등록부 |
| `blog-comments.json` | 파일 유지 | 댓글 이력(최대 1만 개)은 블로그 글 URL로 이어지고, 카드 키가 필요 없다. 옮길 필요가 생기면 v2 단계로 추가 |
| `<profile>/blog-outreach/outreach.sqlite` | 파일 유지 | bun 파이프라인 전용 DB, 카드와 무관 |
| `planning.json` | 파일 유지 | 주간 목표·일정 설정. 카드는 이벤트의 `projectId`로 참조만 하고 화면이 없는 id를 걸러낸다 |
| `photos-catalog.json`, `photos-imports.json`, `icloud-download-copies.json` | 파일 유지 | 사진 카탈로그·가져오기 캐시(재생성 가능한 운영 상태) |
| `youtube-*.json`, `instagram-*.json`(history·connection·watch) | 파일 유지 | 외부 지표 캐시·연결 정보. connection은 비밀 경로라 저장소에 넣지 않는다 |
| `autopilot/`, `scheduler.sqlite`, `schedules.json` | 파일 유지 | 자체 잠금·상태가 있는 별도 실행기 |
| `cover-preferences.json`, `terminal-settings.json`, `workbench.json`, `naver-blog-owner.json`, `blog-publish-webhook*.json`, `blog-publication-check.json`, `blog-extract.json`, `meeting-credit-observations.json` | 파일 유지 | 설정·큐·캐시 |
| `documents/`, `editor/<id>/project.json`, `card-news/`, `media-selection/`, `mobile-bridge/` | 파일 유지 | 편집·산출물 본문과 브리지 상태 |

"파일 유지"는 정본이 그 파일 하나라는 뜻이다. 같은 사실이 저장소에도 있지 않다.

## 접근 경로별 전환

| 경로 | 방식 |
|---|---|
| 앱 main·IPC(`loadDashboard`·`saveDashboard`·`projects:*`), `ContentLibrary`, 블로그 게시·예약, 분석 선택 | `LocalStore`가 저장소로 전환 |
| renderer bridge | IPC 그대로 + `projects.progress()` 추가(카드 진행·weekly goals) |
| MCP 서버(4319, 앱 안 dispatch) | `ports.dashboard()`=`LocalStore`, `ports.runRecords()` 추가 |
| CLI(`reels status`·`report`·`autopilot`·`prepare-media`·opencut) | `LocalStore`, report의 블로그 final은 저장소 run |
| 모바일 브리지 스냅샷 | MCP 경유(위), `monitor.ts`의 블로그 final은 저장소 run |
| autopilot | `LocalStore` |
| weekly-goals / status-report | 저장소 run(`finishedBlogProjects`), 없으면 워크플로 서버 |
| 워크플로 서버 | `ProjectRegistry`(카드 존재 검사, 폼 DB, run 기록) |
| 블로그 탭 목록, 레퍼런스 등록부 | 저장소 질의 / `blog_references` |

## 마이그레이션 (`reels store migrate`)

로컬 Mac 세션이 새 빌드를 설치한 **뒤에** 한다. 새 빌드는 저장소가 없으면 JSON으로 동작하므로 설치와 전환 사이에 앱을 써도 된다.

```sh
# 0) 앱과 워크플로 서버를 끈다(실행 중이면 모든 모드가 APP_RUNNING, exit 6으로 거부).
reels store migrate --dry-run            # 읽기만. 엔티티별 건수, 연결 실패, 추정 연결을 보고
reels store migrate --dry-run --link <runId>=<projectId>   # 연결 실패 run의 주인을 정해 다시 확인
reels store migrate --apply  [--link …]  # 백업 후 reels.sqlite 생성
reels store migrate --verify             # 원본과 저장소 비교(앱을 다시 켜기 전에)
reels store status                       # 건수, 연결 안 된 run, 카드별 진행
```

- **dry-run**: 프로필·워크플로 폴더에 아무것도 쓰지 않는다. SQLite 원본은 OS 임시 폴더의 사본에서 읽고 지운다(원본을 열면 WAL 파일이 생길 수 있어서).
- **apply**: `<profile>/store-backups/<UTC 시각>/`에 `dashboard.json`·`blog-results.json`·`blog-projects.json`·`blog-comments.json`과 `workflows/runs.sqlite`·`checkpoints.sqlite`(WAL 포함) 사본과 `manifest.json`(sha256)을 만든 뒤, 임시 폴더에서 새 파일을 다 만들고 `reels.sqlite`로 rename한다. 원본은 바꾸거나 지우지 않는다.
- **멱등**: 결과는 원본만으로 정해진다(카드 revision과 output 생성 시각은 `dashboard.updatedAt`, run 시각은 checkpoint 시각). 다시 돌리면 같은 파일을 만들어 비교하고 같으면 `unchanged`(백업도 만들지 않음). 이미 앱이 저장소에 쓴 뒤라 다르면 `STORE_DIVERGED`(exit 5)로 덮어쓰지 않는다.
- **run 연결**: ① run의 projectId가 있는 카드 → 그대로 ② 비었거나 없는 카드면, 작업공간 안의 자료를 가진(또는 작업공간을 품은 folder 자료의) 카드가 정확히 하나일 때 그 카드(`inferredLinks`로 보고) ③ `--link` ④ 그래도 없으면 연결 없이 기록하고 `linkFailures`에 남긴다. 나중에 `reels store link-run <runId> <projectId>`.
- **블로그 output**: 블로그 게시 기록이 있는 카드, 원고가 연결된 카드(이전 목록 규칙), 블로그 run이 있는 카드, 이전 `blog-projects.json`의 카드에 만든다. 그래서 전환 직후 블로그 탭에서 빠지는 글이 없다.
- **보고**: `counts`(projects, publications, outputs, blogProjects, runs, runsLinked/Inferred/LinkedByFlag/Unlinked, forms, blogReferences, legacyBlogProjects), `sources`(읽음/없음), `linkFailures`(run·form·legacy-blog-project), `inferredLinks`, verify는 `mismatches`(`STORE_MISMATCH`, exit 5).

### 되돌리기

앱을 끄고 `reels.sqlite`(와 `-wal`·`-shm`)를 다른 곳으로 옮기면 다음 실행부터 `dashboard.json`으로 돌아간다. 전환 뒤 저장소에서 바꾼 내용은 JSON에 없다. 워크플로 폼은 전환 뒤 저장소에만 쓰이므로 되돌린 뒤에는 전환 시점의 `runs.sqlite` 폼이 보인다.

## 아직 전환하지 않은 것

- 워크플로 화면의 run 생성 폼(`WorkflowPanel`)과 폼 생성의 projectId 입력은 여전히 자유 입력 칸이다. 서버가 검사해 거부하지만 카드 선택 목록으로 바꾸지 않았다(다른 브랜치의 recall UI 작업과 충돌을 피함).
- MCP·IPC에서 레퍼런스 폴더를 카드에 붙이는 입력(`BlogResults.register`의 `projectId`)은 저장소 API만 있고 도구 인자로 노출하지 않았다.
- `blog-comments.json`, `planning.json` 등 "파일 유지" 항목.
- `scripts/blog-review.ts`·`blog-sticker-review.ts`는 `readBlogProjects`(편집 가능한 프로젝트)를 쓰므로 원고 없는 pending 글은 다루지 않는다(의도).
- run의 채널 판정은 모두 `blog`다. 다른 채널용 정의가 생기면 정의에 채널을 선언하게 하고 `outputChannelOfRun`을 바꾼다.

## Mac 검증 필요

- 패키징된 앱(Electron 45)에서 `process.getBuiltinModule("node:sqlite")`로 저장소 열기, 앱 시작 시 내장 워크플로 서버가 `profile`로 run 기록하기.
- 실데이터 `reels store migrate --dry-run → --apply → --verify`, 앱 재시작 뒤 카드 진행 줄·블로그 탭 pending 행·weekly goals 확인.
- 모바일 브리지 LaunchAgent가 저장소 모드에서 스냅샷을 만들고 사이트가 400 없이 받는지(payload 모양은 그대로).
- `SingletonLock` 기반 앱 실행 감지가 macOS에서 동작하는지.
