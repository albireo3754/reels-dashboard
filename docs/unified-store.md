# 통합 저장소 (`reels.sqlite`)

콘텐츠 카드, 카드의 채널별 산출물(output), 워크플로 run 기록, 입력 폼, 블로그 레퍼런스 폴더를 앱·MCP·CLI·모바일 브리지·autopilot·워크플로 서버가 함께 쓰는 **SQLite 파일 하나**에 둔다. 이 문서가 설계 정본이다. 구현은 `src/backend/storage/`, 파생 규칙은 `src/domain/content/project-progress.ts`, 마이그레이터는 `src/backend/migration/store-migrate.ts`(`reels store`).

## 왜

카드(`dashboard.json`)와 블로그 작업 진행(`runs.sqlite`·`checkpoints.sqlite`)이 서로 다른 곳에 있고 이어지지 않았다. 블로그 run이 긴 초안을 끝내고 recall 입력을 기다려도 같은 카드는 stage `idea`, nextAction은 첫 단계 그대로였다. 블로그 탭은 원고 frontmatter(`markup: 1`)로만 프로젝트를 골라서 원고가 아직 없는 recall 단계 글은 블로그 탭에도 대시보드에도 보이지 않고 (지금은 없앤) 워크플로 탭에만 보였다. run의 `projectId`는 검사 없는 자유 입력이었다.

[production-projects.md](production-projects.md)의 "카드 하나 = 제작 프로젝트, 채널별 산출물, projectId가 모든 화면·MCP·세션의 공용 키"를 저장소 수준에서 구현한다.

## 결정

| 항목 | 결정 | 근거 |
|---|---|---|
| 형식 | SQLite 파일 하나 | 카드·output·run·폼을 외래 키로 묶고(존재 검사, 삭제 시 처리), 여러 프로세스가 트랜잭션으로 같이 쓴다. JSON 파일 여러 개로는 "run은 있는 카드에만"을 원자적으로 지킬 수 없다. |
| 드라이버 | Node 내장 `node:sqlite`(`DatabaseSync`) | 워크플로 런타임(`runs.sqlite`, `sqlite-checkpointer.ts`)과 scheduler·notes가 이미 쓴다. Electron main과 일반 Node가 같은 코드로 열고, better-sqlite3 같은 ABI 묶인 네이티브 모듈이 없다. `src/backend/storage/sqlite.ts`가 처음 쓸 때 불러오며 Node 22의 SQLite ExperimentalWarning 한 줄만 감춘다(CLI·브리지 stderr 오염 방지). outreach는 bun 파이프라인이라 `bun:sqlite`를 그대로 둔다. |
| 위치 | `<앱 프로필>/reels.sqlite` (앱 userData, 기본 `~/Library/Application Support/Reels Dashboard`, `REELS_USER_DATA`로 바꿈) | CLI(`profileRoot`), autopilot, report, 모바일 브리지(`mobile-bridge/`의 상위), MCP(앱 안)가 이미 이 폴더를 프로필로 쓴다. 워크플로 서버만 `~/.local/share/reels-dashboard/workflows`를 썼으므로 서버에 `profile`을 넘긴다(앱 내장: `app.getPath("userData")`, 단독 `npm run workflow serve`: `REELS_USER_DATA` 또는 기본 프로필). 워크플로 엔진 상태(checkpoint)는 그 폴더에 남는다(아래). |
| 파일 권한 | `reels.sqlite`·`runs.sqlite`·`checkpoints.sqlite`와 그 `-wal`/`-shm`을 **0600**으로 둔다. 여는 쪽(`src/backend/storage/sqlite.ts`의 `privateSqliteFile`)이 WAL을 만들기 전에 맞추고, 예전 빌드가 0644로 만든 파일도 처음 열 때 조인다. 링크는 따라가지 않는다 | 카드 본문·원고·워크플로 지시·폼 답변이 들어간다. 프로필의 다른 파일(`dashboard.json`·자격 파일·`store-backups`)과 같은 수준으로 둔다 |
| 동시 접근 | WAL, `busy_timeout=5000`, `foreign_keys=ON`, 쓰기는 짧은 `BEGIN IMMEDIATE` 하나 | 읽기는 막히지 않고, 쓰기는 파일 단위로 직렬화된다. 트랜잭션 안에서 await하지 않는다(콜백은 동기). |
| 쓰기 규칙 | 테이블마다 writer 역할 하나(아래 표) | 같은 사실을 두 곳에서 고치지 않는다. |
| 카드 쓰기 경합 | 낙관적: 새로 읽기 → 변경 계산(락 밖) → `BEGIN IMMEDIATE`에서 revision이 같을 때만 커밋. 기대 revision 없이 부른 쓰기는 최대 3번 다시 계산, 있으면 `STALE_DASHBOARD` | 기존 `LocalStore.update` 계약(`expectedUpdatedAt`, `STALE_DASHBOARD`)을 그대로 지킨다. |
| 카드 읽기 | `projects`·`outputs`·revision을 **하나의 읽기 트랜잭션**(`UnifiedStore.read`, `BEGIN DEFERRED`)에서 읽는다. 쓰기 트랜잭션 안에서 부르면 그 트랜잭션에 합류한다 | 여러 SELECT 사이에 다른 프로세스가 커밋하면 옛 게시 기록과 새 revision이 섞여 revision 검사를 통과한 채 게시 기록을 되돌린다(PR #73 리뷰 must 2). 한 스냅샷이면 revision이 맞을 때 내용도 맞다. |
| 모르는 필드 | 카드 JSON의 최상위 필드 중 이 빌드가 모르는 것(`knownProjectKeys` 밖)은 `projects.data`에 **그대로** 둔다. 앱·MCP가 받는 `dashboard()`는 엄격한 모양(모르는 필드 제외), 저장은 원문 보존. 저장 시 넘어온 값에 없으면 저장돼 있던 값을 유지한다 | 새 빌드가 쓴 필드나 dashboard.json에만 있던 필드가 구 빌드의 저장 한 번으로 사라지지 않게(must 3). 중첩된 모르는 필드는 엄격 스키마가 거부하므로 마이그레이션 전에 드러난다. |
| 스키마 버전 | `PRAGMA user_version`. `schema.ts`의 `steps[n]`이 v n→n+1. 발행된 단계는 고치지 않고 덧붙인다. 여는 쪽이 쓰기 락 안에서 버전을 다시 읽고 올린다. 파일이 코드보다 새로우면 `STORE_TOO_NEW`로 읽지도 쓰지도 않는다. | 여러 프로세스가 동시에 열어도 한 번만 올라간다. 구버전 앱이 새 파일을 망가뜨리지 않는다. |
| 전환 방식 | 프로필에 `reels.sqlite`가 **있으면** 모든 경로가 저장소를 쓰고 `dashboard.json`은 다시 읽지도 쓰지도 않는다. **없으면** 지금처럼 JSON. 파일은 `reels store migrate --apply`만 만든다. | 코드 배포와 데이터 전환을 나눈다. 어느 순간에도 정본은 하나다. |

## 엔티티와 스키마 (v3)

```
projects ─┬─< outputs (project_id, channel) ─┬─< workflow_runs (project_id, channel)
          │                                   │        └─ (폼) experience_records.project_id (생성 열)
          └─< blog_references.project_id (선택)
```

| 테이블 | 내용 | 키·제약 |
|---|---|---|
| `meta` | `dashboard_updated_at`(카드 revision), `migration_sources`(마이그레이션 원본 해시), `migration_links`(apply의 `--link`), `migration_accepted_missing_runs`(apply의 `--accept-missing-run`) | |
| `projects` | 카드 하나 = 행 하나. `data`는 카드 JSON 전체이고 `publications` 값만 `null`로 바뀐다(키는 남겨 순서·유무 보존). `position`=보드 순서, `kind`·`title`·`stage`·`date`는 질의용 복사 | PK `id` |
| `outputs` | 카드의 채널별 산출물. `publication`은 기존 `Project.publications[]` 항목 그대로(게시 상태), `position`은 그 배열 순서. 게시 기록 없이 run만 있는 output은 `publication=NULL`. `registered`(v2)=1은 **등록**으로 생긴 output(블로그 원고 연결, 이전 `blog-projects.json`): 게시 기록·run이 없어도 남고 `releaseOutput`(명시적 해제)이나 카드 삭제로만 사라진다. 등록되지 않은 output은 게시 기록도 run도 없어지면 지워진다 | PK `(project_id, channel)`, FK→projects `ON DELETE CASCADE ON UPDATE CASCADE`, `publication`과 `position`은 같이 NULL |
| `workflow_runs` | run의 공개 기록: 제목, 정의(`builtin:blog`·정의 파일 경로·NULL=구 고정 단계), 정의 id(`definition_id`, v3: run에 저장된 정의의 `id`, 예 `blog`, 2026-12-25 전 run은 `blog-v3`. v2 파일을 올릴 때 `builtin:` 행은 이름으로 채우고, 파일 정의 run은 워크플로 런타임이 열 때 모든 기록을 다시 쓰며 채운다), 정의 제목, 상태, 단계, step id·제목, 대기 사유(`input`·`review`·`task`·`adopt`), 보류 사유, 작업공간, 생성·갱신 시각, `origin`(`runtime`·`migration`) | PK `id`, FK `(project_id, channel)`→outputs `ON DELETE SET NULL ON UPDATE CASCADE` |
| `experience_records` | 입력 폼과 답변(런타임이 `runs.sqlite`에 쓰던 표 그대로). `project_id`는 `json_extract(data,'$.projectId')` 가상 생성 열 | PK `run_id`(폼 id 또는 run id) |
| `blog_references` | 레퍼런스 추출 결과 폴더(이전 `blog-results.json`), 순서 | PK `id`, `project_id` 선택 FK `ON DELETE SET NULL` |

채널(`outputChannels`)은 게시 채널(`instagram`=릴스, `naver-clip`, `blog`, `youtube`)과 `card-news`다. run의 채널은 그 run의 **타깃**에서 나온다.

### 데이터소스와 타깃 — 2026-12-30

```
데이터소스(카드 + 자료)     어디로 낼지 모른다. 쌓기만 한다
      │  워크플로 시작 = 라벨링(target)
      ▼
타깃(outputs 행) ─┬─ workflow_runs   그 타깃을 만드는 작업
                  └─ publication     그 타깃의 게시 상태
```

- 카드에는 브랜드·계정 필드가 없다. 원본 하나가 여러 타깃이 되고(로지 촬영분이 후라이윤 유튜브로도 나간다), 라벨은 output마다 붙는다.
- 타깃 목록은 `src/domain/workflow/output-targets.ts` 하나다: `rosy-reels`·`rosy-clip`·`rosy-blog`·`rosy-card-news`·`firyoon-youtube`. id에 계정이 들어 있어 "blog"만 보고 남의 블로그를 고르지 않는다.
- run을 만들 때 `create`의 `target`이나 정의 YAML의 `target`으로 정한다. 둘이 다르면 `TARGET_MISMATCH`, 프로필에 묶인 서버에서 둘 다 없으면 `TARGET_REQUIRED`로 거부하고 아무것도 기록하지 않는다. 정의 id가 `blog`·`blog-v3`이면 필드가 없어도 `rosy-blog`다.
- 저장 키는 channel 그대로다. 채널마다 계정이 하나라서 성립한다. 같은 채널에 두 번째 계정이 생기면 `outputs` 키를 타깃으로 바꾸는 스키마 v4가 필요하다.
- 처음 기록된 뒤에는 저장소의 channel이 정본이고 런타임의 `get`·`list`·`context`도 그것을 돌려준다. 잘못 붙은 라벨은 `reels store relabel-run <runId> <target>`로 고친다. 앱이 켜져 있어도 된다. 옛 output이 남으면 `previousKept`가 이유(`publication`·`registered`·`other-runs`)를 말한다.
- 블로그 탭·기억 메모·완료 글 신호는 blog run만 본다. 같은 카드의 다른 타깃 run은 섞이지 않는다.
- 라벨이 생기는 다른 길: 게시 기록(`reels_set_publication`·`reels_upsert_content`, run 전에 적는 계획이라 run을 요구하지 않는다)과 `markup: 1` 원고 연결(로지 블로그 전용).

### 프로젝트 키 규칙

- **run**: 새 run은 projectId가 **필수**이고 카드가 **있어야** 한다(`PROJECT_REQUIRED`·`PROJECT_NOT_FOUND`). 서버에 profile이 있으면 마이그레이션 전에도 `dashboard.json`으로 검사한다. run의 소유 카드는 저장소에 처음 기록될 때 정해지고 그 뒤 엔진 상태의 projectId가 비어 있어도 바뀌지 않는다. 옮기거나 고치는 길은 `reels store link-run`뿐이다.
- **form**: 실행 전 공유 폼이 있어서 projectId는 선택이다. 적었다면 카드가 있어야 한다. run에 묶인 폼(run id가 폼 id이거나 `workflowRunId`가 그 run)은 run의 카드를 따른다: `link-run`·카드 병합·마이그레이션의 추정 연결·`--link`가 run을 옮기면 같은 트랜잭션에서 그 폼의 `projectId`만 바꾼다(답변·revision·폼 스냅샷은 그대로).
- **런타임이 보는 소유 카드**: 저장소가 있으면 런타임의 `get`·`list`·`context`의 `projectId`, 새로 등록하는 workflow 폼의 `projectId`는 checkpoint 속 값이 아니라 저장소 `workflow_runs.project_id`다. 그래서 run을 옮긴 뒤 재시작해도 작업자가 받는 카드, 카드별 폼 검색, 카드 진행 줄이 같다.
- **blog reference**: 선택. 레퍼런스는 다른 사람의 글이라 카드 없이도 의미가 있다. `BlogResults.register(dir, projectId)`로 붙일 수 있다.
- **blog comment** (`blog-comments.json`)와 **outreach** (`outreach.sqlite`): 키를 두지 않는다. 댓글은 게시 URL로, 이웃 활동은 카드와 무관하다(아래 분류).
- 카드를 지우면 그 output도 지워지고 run·레퍼런스는 **연결 해제**(NULL)로 남는다. 카드를 합치면(`production.mergedIds`에 지운 id가 있으면) run·레퍼런스가 남는 카드로 옮겨진다.

## 쓰기 규칙 (테이블별 writer)

| 테이블 | writer | 다른 쪽 |
|---|---|---|
| `projects`, `outputs.publication` | `LocalStore.update`/`save`를 부르는 모든 경로(앱 IPC, MCP 도구, CLI, autopilot, 스크립트) | 읽기만 |
| `outputs`(run용 행), `workflow_runs`, `experience_records` | **워크플로 런타임**(4318 서버 프로세스 하나, `runs.sqlite`의 owner 잠금이 보장) | 읽기만. 예외: `reels store link-run`·`relabel-run`(사람이 고치는 소유 카드와 타깃) |
| `blog_references` | 앱(`BlogResults`) | 읽기만 |
| 파일 전체 생성 | `reels store migrate --apply` | 앱·서버가 꺼져 있을 때만, 마이그레이션 잠금을 쥔 동안 |

### run 기록과 엔진 상태

워크플로 엔진의 재개 상태(LangGraph checkpoint, `runs.sqlite`의 run id 목록·owner·SDK job)는 `REELS_WORKFLOW_DATA`에 그대로 둔다. 그것은 실행 장치의 내부 상태이고 다른 프로그램이 읽지 않는다. `workflow_runs` 행은 run의 **공개 기록**이며 카드·블로그 탭·weekly goals·CLI가 읽는 유일한 곳이다.

- 런타임은 직렬화된 작업(create·submit·restart·stop·폼 적용 등)이 끝날 때마다 그 작업이 건드린 run을 다시 읽어 기록한다(`runtime.ts`의 `publishTouched`). 사실이 같으면 쓰지 않으므로 `updatedAt`은 "run이 움직인 때"다.
- 서버가 시작할 때 모든 run을 다시 기록한다. 기록 직전에 프로세스가 죽어도 다음 시작에서 맞춰진다.
- 기록이 실패하면(일시적 `SQLITE_BUSY`·IO 오류) 그 run을 **재시도 목록**에 남긴다. 다음 직렬화 작업마다, 그리고 다른 작업이 없어도 15초 뒤 타이머로 다시 기록한다. 밀린 기록은 `context`의 `storeRecord: {saved:false, error, since}`와 런타임 `storeRecords()`로 드러난다.
- 소유 카드(`project_id`)는 저장소가 정본이고 엔진 상태로 덮어쓰지 않는다.

## 파생 상태 (카드에 되쓰지 않음)

`src/domain/content/project-progress.ts`의 순수 함수가 run 기록에서 계산한다. 카드의 `stage`·`nextAction`은 사용자가 정한 값으로 남는다.

- **카드 진행** `projectProgress(runs)`: 열린 run(waiting·blocked) 중 최근 갱신 → 없으면 최근 완료(ready) → 없으면 최근 취소 run 하나. 요약은 `정의 · 단계 · 대기 사유`(예: `블로그 · 기억 되살리기 · 입력 대기`), `runId`, 열린 run 수(워크플로 화면 링크 `link`는 2026-12-16 탭 제거와 함께 없앴다). 앱 카드(`ProjectCard`의 "진행 · …" 줄), 블로그 탭 행, MCP `reels_list_projects`(기본 요약은 카드의 `progress` 한 줄, `view: "full"`은 `projectProgress`)·`reels_get_content.progress`, `reels store status`가 이 값을 보여준다. 앱은 IPC `projects:progress`로 받는다. 대시보드의 지금 제작 중·콘텐츠 카드·자료 상세는 같은 진행 요약을 표시한다. 최종 검토가 끝난 run도 표시하며, 사용자가 정한 카드 단계와 채널별 게시 상태는 따로 읽을 수 있다.
- **블로그 프로젝트 목록**: 블로그 output이 있는 카드(블로그 게시 기록, 블로그 run, 또는 등록). 전환 뒤 카드에 blog-markup 원고를 새로 연결하면 블로그 목록을 읽을 때 그 카드의 블로그 output을 **등록**한다(마이그레이션과 같은 규칙). 원고(frontmatter `markup: 1`)는 목록에 넣을지가 아니라 **편집기를 열 수 있는지**만 정한다. 원고가 없으면 `manuscript: false`로 목록에 있고 "원고 없음"으로 열기가 막힌다. 마이그레이션 전에는 이전 규칙(원고가 있는 카드) 그대로다.
- **weekly goals의 블로그 final 판정**: 저장소가 있으면 `finishedBlogProjects(runs)`(정의 id가 `blog`·`blog-v3`인 run이 ready인 카드. 내장 이름이나 파일 경로가 아니라 run에 저장된 정의의 `id`로 보므로 작업공간 공유 정의 `workflows/blog.yaml`로 돈 run과 옛 `builtin:blog-v3` run이 함께 잡힌다). 없으면 이전처럼 워크플로 서버 `list`(같은 규칙: `run.definition.definition.id`).

## 파일로 남는 것

- **문서 본문**: 글 원고, `STATUS.md`, recall 메모, 리뷰 레이어, 레이아웃 초안(`blog-drafts/`), 미디어는 지금처럼 파일이다. 저장소에는 카드의 `resources[].path`(경로)만 있다. 해시가 필요한 run은 엔진이 `trackedFiles` 해시를 checkpoint에 둔다.
- **JSON export**: 모바일 사이트 스냅샷(`registry.json`·사이트 payload)은 브리지가 MCP `reels_list_projects`의 전체 보기(`view: "full"`) `dashboard`로 만든다. `dashboard` 모양은 바뀌지 않았으므로 **사이트 스키마 변경·사이트 선배포는 필요 없다**. `public/snapshot.json`(공개 스냅샷 export)도 같은 `Dashboard`에서 만든다. 이들은 저장소에서 만드는 읽기 전용 결과물이고 다시 읽어 들이지 않는다.
- 마이그레이션 뒤 `dashboard.json`·`blog-results.json`은 손대지 않고 그 자리에 남지만 **정본이 아니다**(아무도 읽거나 쓰지 않는다). 백업은 `store-backups/<시각>/`에 따로 있다.

## 프로필 파일 분류

| 파일 | 분류 | 이유 |
|---|---|---|
| `dashboard.json` | **저장소로 이전** (`projects`·`outputs`) | 카드 정본 |
| `blog-projects.json` (11-12 이후 읽지 않음) | 저장소로 이전하지 않음. 마이그레이터가 같은 id 카드에 블로그 output을 만들고, 없는 id는 연결 실패로 보고 | 이미 폐기된 등록부 |
| 워크플로 `runs.sqlite`의 `experience_records` | **저장소로 이전** (`experience_records`) | 폼은 run·카드에 속한다 |
| 워크플로 run (checkpoint 속 run 상태) | **기록을 저장소로** (`workflow_runs`), 엔진 상태는 워크플로 폴더에 | 위 "run 기록과 엔진 상태" |
| `blog-results.json` | **저장소로 이전** (`blog_references`) | 프로젝트와 이어질 수 있는 등록부 |
| `blog-comments.json` | 파일 유지 | 댓글 이력(최대 1만 개)은 블로그 글 URL로 이어지고, 카드 키가 필요 없다. 옮길 필요가 생기면 다음 스키마 단계로 추가(아래 "후속") |
| `<profile>/blog-outreach/outreach.sqlite` | 파일 유지 | bun 파이프라인 전용 DB, 카드와 무관 |
| `planning.json` | 파일 유지 | 주간 목표·일정 설정. 카드는 이벤트의 `projectId`로 참조만 하고 화면이 없는 id를 걸러낸다 |
| `photos-catalog.json`, `photos-imports.json`, `icloud-download-copies.json` | 파일 유지 | 사진 카탈로그·가져오기 캐시(재생성 가능한 운영 상태) |
| `youtube-*.json`, `instagram-*.json`(history·connection·watch) | 파일 유지 | 외부 지표 캐시·연결 정보. connection은 비밀 경로라 저장소에 넣지 않는다 |
| `autopilot/`, `scheduler.sqlite`, `schedules.json` | 파일 유지 | 자체 잠금·상태가 있는 별도 실행기 |
| `cover-preferences.json`, `terminal-settings.json`, `workbench.json`, `naver-blog-owner.json`, `blog-publish-webhook*.json`, `blog-publication-check.json`, `blog-extract.json` | 파일 유지 | 설정·큐·캐시 |
| `meeting-credit-observations.json`, `meeting-credit-reservations.jsonl`, `meeting-credit.lock` | 파일 유지 | 공통 [API 크레딧](api-credit.md)의 잔액 스냅샷과 예약·정산 원장(앱과 `reels blog-outreach` 두 프로세스가 공유, 이름은 회의록 시절 그대로). 잠금은 macOS 커널 flock 또는 배타 파일이라 저장소에 옮길 수 없다 |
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
# 0) 앱과 워크플로 서버(내장·npm run start:server 모두)를 끈다(실행 중이면 모든 모드가 APP_RUNNING, exit 6으로 거부).
reels store migrate --dry-run            # 읽기만. 엔티티별 건수, 연결 실패, 추정 연결을 보고
reels store migrate --dry-run --link <runId>=<projectId>   # 연결 실패 run의 주인을 정해 다시 확인
reels store migrate --apply  [--link …]  # 백업 후 reels.sqlite 생성
reels store migrate --verify             # 원본과 저장소 비교(앱을 다시 켜기 전에). apply의 --link를 저장소에서 다시 쓴다
# checkpoint를 읽을 수 없는 run이 있으면 apply·verify가 RUNS_MISSING(exit 5). 원본을 복구하거나,
# 빼도 되는 run이면 명시한다: reels store migrate --apply --accept-missing-run <runId>
reels store status                       # 건수, 연결 안 된 run, 카드별 진행
```

- **쓰는 프로세스 검사**: Electron `SingletonLock`, 앱 `agent/connection.json`, 그리고 `runs.sqlite`의 `owner` 행(사본에서 읽음)의 pid가 살아 있으면 모든 모드를 거부한다. 앱만 껐다고 단독 워크플로 서버까지 멈춘 것으로 보지 않는다. 서버는 구 `runs.sqlite`의 폼 연결을 끝까지 쓰므로, 켜 둔 채 전환하면 그 뒤 입력이 새 저장소와 갈라진다(must 1).
- **마이그레이션 잠금**: apply는 `<profile>/reels.sqlite.migrate-lock`(pid)을 `wx`로 잡은 **뒤** 쓰는 프로세스를 검사하고, 워크플로 서버는 owner 행을 쓴 **뒤** 잠금을 확인해 쥐어져 있으면 `STORE_MIGRATING`으로 시작하지 않는다. 어느 순서로 겹쳐도 한쪽이 다른 쪽을 본다. 두 번째 마이그레이터와 잠금 중의 dry-run·verify는 `MIGRATION_RUNNING`(exit 6). 죽은 pid의 잠금은 갈아 끼운다. rename 직전에 쓰는 프로세스와 원본 해시를 한 번 더 확인하고, 바뀌었으면 `SOURCES_CHANGED`로 멈춘다.
- **dry-run**: 프로필·워크플로 폴더에 아무것도 쓰지 않는다. SQLite 원본은 OS 임시 폴더의 사본에서 읽고 지운다(원본을 열면 WAL 파일이 생길 수 있어서).
- **apply**: `<profile>/store-backups/<UTC 시각>/`에 `dashboard.json`·`blog-results.json`·`blog-projects.json`·`blog-comments.json`과 `workflows/runs.sqlite`·`checkpoints.sqlite`(WAL 포함) 사본과 `manifest.json`(sha256, 있던 `-wal`·`-shm`도 각각 기록)을 만든 뒤, 임시 폴더에서 새 파일을 다 만들고 `reels.sqlite`로 rename한다. 원본은 바꾸거나 지우지 않는다.
- **멱등**: 결과는 원본만으로 정해진다(카드 revision과 output 생성 시각은 `dashboard.updatedAt`, run 시각은 checkpoint 시각). 다시 돌리면 같은 파일을 만들어 비교하고 같으면 `unchanged`(백업도 만들지 않음). 이미 앱이 저장소에 쓴 뒤라 다르면 `STORE_DIVERGED`(exit 5)로 덮어쓰지 않는다.
- **run 연결**: ① run의 projectId가 있는 카드 → 그대로 ② 비었거나 없는 카드면, 작업공간 안의 자료를 가진(또는 작업공간을 품은 folder 자료의) 카드가 정확히 하나일 때 그 카드(`inferredLinks`로 보고) ③ `--link` ④ 그래도 없으면 연결 없이 기록하고 `linkFailures`에 남긴다. 나중에 `reels store link-run <runId> <projectId>`. 원본에 없는 run ID를 적은 `--link`(오타)는 `UNKNOWN_LINK`로 거부한다. 연결된 run의 workflow 폼은 그 카드로 맞춘다.
- **run 누락**: `runs.sqlite`의 run ID마다 checkpoint를 읽어 대응을 전수 확인한다. checkpoints.sqlite가 없거나, 그 ID의 checkpoint·run 상태가 없으면 `missingRuns`에 이유와 함께 넣고 apply·verify를 `RUNS_MISSING`으로 실패시킨다(projectId가 없는 정상 run은 연결 실패일 뿐 누락이 아니다). 원본 파일이 남는다는 사실을 성공의 근거로 삼지 않는다. `--accept-missing-run <runId>`로 명시한 것만 빼고 진행하며, 그 목록은 저장소 meta에 남아 verify가 같은 판단을 한다.
- **원문 보존**: 원본 카드의 모든 필드(경로 단위)가 저장될 카드에 같은 값으로 있는지 apply 전에 확인한다. 보존할 수 없는 필드(예: dashboard 최상위의 모르는 필드)는 `unpreservable`로 보고하고 apply는 `UNPRESERVABLE_FIELDS`(exit 5)로 거부한다.
- **블로그 output**: 블로그 게시 기록이 있는 카드, 원고가 연결된 카드(이전 목록 규칙), 블로그 run이 있는 카드, 이전 `blog-projects.json`의 카드에 만든다. 원고·이전 등록부 카드는 **등록**(`registered=1`)으로 만들어 다른 카드를 저장해도 지워지지 않는다(must 4). 그래서 전환 직후와 그 뒤에도 블로그 탭에서 빠지는 글이 없다.
- **verify**: 두 가지를 따로 본다. ① 저장 데이터: 원본에서 지금 다시 만든 저장소와 **모든 테이블의 모든 행·열을 양방향으로** 비교한다(run의 제목·상태·단계·정의·시각, 추가/누락 run·폼·output, output 등록, 폼의 소유 카드). 원본 카드의 필드(모르는 필드 포함)가 저장된 카드 원문에 남아 있는지도 본다. `--link`·`--accept-missing-run`을 주지 않으면 apply가 meta에 남긴 값을 쓴다. ② 원본 해시: `migration_sources`가 지금 원본의 해시와 같은지. 둘 중 하나라도 다르면 `mismatch`.
- **보고**: `counts`(projects, publications, outputs, blogProjects, runs, runsLinked/Inferred/LinkedByFlag/Unlinked/Missing, forms, blogReferences, legacyBlogProjects), `sources`(읽음/없음), `linkFailures`(run·form·legacy-blog-project), `inferredLinks`, `missingRuns`, `unpreservable`, verify는 `mismatches`(`STORE_MISMATCH`, exit 5).

### 되돌리기

앱을 끄고 `reels.sqlite`(와 `-wal`·`-shm`)를 다른 곳으로 옮기면 다음 실행부터 `dashboard.json`으로 돌아간다. 전환 뒤 저장소에서 바꾼 내용은 JSON에 없다. 워크플로 폼은 전환 뒤 저장소에만 쓰이므로 되돌린 뒤에는 전환 시점의 `runs.sqlite` 폼이 보인다.

## 후속: 아직 옮기지 않은 저장소들의 통합 여부와 기준

PR #73 리뷰 must 8(`blog-comments.json`·`outreach.sqlite`·`planning.json` 등이 마이그레이션에서 빠짐)은 이번 범위가 아니다. 어떤 파일을 저장소로 옮길지는 아래 기준으로 하나씩 정하고, 옮길 때는 스키마 단계(v3…)와 마이그레이터 입력·verify 비교·백업 목록을 같이 늘린다.

**옮기는 기준** (하나라도 해당하면 후보)

1. 카드 키(`projectId`)나 output·run과 **외래 키 관계**가 있어서 존재 검사·삭제 처리·카드 병합 인계가 필요하다.
2. **두 프로세스 이상**이 쓰고(앱+MCP+CLI+브리지+autopilot), 지금 파일 단위 원자 쓰기만으로 경합을 막고 있다.
3. 카드 화면·블로그 탭·weekly goals처럼 저장소 데이터와 **한 질의로 같이 읽어야** 한다.

**옮기지 않는 기준**: 별도 실행기의 자체 잠금·상태(autopilot, scheduler), 다른 런타임 전용 DB(bun 파이프라인), 재생성 가능한 캐시, 비밀·연결 정보, 파일 본문.

| 저장소 | 판단 | 옮길 조건 |
|---|---|---|
| `blog-comments.json` | 보류(파일 유지) | 댓글을 카드·블로그 output(게시 URL)에 묶어 카드 화면에서 보거나, 댓글 처리 상태를 여러 프로세스가 동시에 쓰게 되면 `outputs(project_id,'blog')`에 FK를 둔 `blog_comments` 테이블로 옮긴다. 그 전까지 URL이 연결 키다. |
| `blog-outreach/outreach.sqlite` | 옮기지 않음 | bun 파이프라인 전용(`bun:sqlite`)이고 카드와 무관하다. 이웃 활동을 카드 결과로 보여줄 필요가 생기면 통합 대신 읽기 전용 요약을 내보낸다. |
| `planning.json` | 보류 | 이벤트의 `projectId`가 이미 카드를 참조한다(화면이 없는 id를 거른다). 카드 삭제·병합 때 이벤트가 따라가야 하거나 MCP·autopilot이 동시에 쓰기 시작하면 `planning_events`(FK `ON DELETE SET NULL`)로 옮긴다. |
| `editor/<id>/project.json`, `card-news/` | 옮기지 않음 | 편집 본문(크고 자주 바뀜). 카드와의 연결은 `production`·`resources`가 이미 저장소에 있다. |
| `autopilot/`, `scheduler.sqlite`, 지표·연결 캐시 | 옮기지 않음 | 위 "옮기지 않는 기준". |

## 아직 전환하지 않은 것

- 폼 생성의 projectId 입력은 여전히 자유 입력이다. 서버가 검사해 거부한다. (run 생성 폼은 2026-12-16 워크플로 탭과 함께 없앴다.)
- MCP·IPC에서 레퍼런스 폴더를 카드에 붙이는 입력(`BlogResults.register`의 `projectId`)은 저장소 API만 있고 도구 인자로 노출하지 않았다.
- `blog-comments.json`, `planning.json` 등 "파일 유지" 항목.
- `scripts/blog-review.ts`·`blog-sticker-review.ts`는 `readBlogProjects`(편집 가능한 프로젝트)를 쓰므로 원고 없는 pending 글은 다루지 않는다(의도).
- `markup: 1` 원고로 생긴 등록(`registered=1`)을 푸는 명령은 없다(`releaseOutput`은 저장소 API만 있다).

## Mac 검증 필요

- 패키징된 앱(Electron 45)에서 `process.getBuiltinModule("node:sqlite")`로 저장소 열기, 앱 시작 시 내장 워크플로 서버가 `profile`로 run 기록하기.
- 실데이터 `reels store migrate --dry-run → --apply → --verify`, 앱 재시작 뒤 카드 진행 줄·블로그 탭 pending 행·weekly goals 확인.
- 모바일 브리지 LaunchAgent가 저장소 모드에서 스냅샷을 만들고 사이트가 400 없이 받는지(payload 모양은 그대로).
- `SingletonLock` 기반 앱 실행 감지가 macOS에서 동작하는지.
- 단독 워크플로 서버(`npm run start:server`)를 켠 채 `reels store migrate --dry-run`이 `APP_RUNNING`(워크플로 서버 pid)으로 거부되는지, 마이그레이션 중 앱을 켜면 내장 워크플로 서버가 `STORE_MIGRATING`으로 시작하지 않고 앱 안내가 보이는지.
- 기억 메모를 기다리는 run의 카드 진행 줄에 있는 「기억 메모 열기」가 블로그 탭의 그 run 작업판을 여는지, 창을 띄워 둔 채 run이 움직이면 10초 안에 진행 줄이 바뀌는지.
