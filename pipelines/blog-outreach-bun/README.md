# 블로그 이웃 소통 (Bun · bun:sqlite)

`pipelines/blog-outreach`(Python)의 기록 계층과 OpenBot 예약 실행기(`run.py`)를 Bun으로 옮긴 것이다. 같은 SQLite 파일·스키마(`schema_migrations` 1·2)를 쓰고, 명령·인자·출력·상태 전이·중복 규칙이 `outreach.py`·`export.py`·`run.py`와 같다. 기록 명령(`init`~`export`)은 저장만 하고 네이버·카카오톡에 아무것도 보내지 않는다. `start`·`vote`는 예약 실행이라 카카오톡 방을 읽고, 공개 글을 내려받고, Aside에 글 하나를 맡긴다.

## 실행

```sh
reels blog-outreach <command> [options]           # 설치본·번들: dist-cli/blog-outreach.js를 bun으로 실행
bun pipelines/blog-outreach-bun/cli.ts <command>  # 저장소에서 직접
```

`reels blog-outreach`는 Node CLI builtin(`src/app/cli/blog-outreach.ts`)이다. bun을 `REELS_BUN` → `PATH` → `~/.bun/bin/bun` 순으로 찾고(없으면 `BUN_NOT_FOUND`, exit 11), 실행 중인 `reels.mjs` 옆의 `blog-outreach.js`(개발 실행이면 이 폴더의 `cli.ts`)를 자식 프로세스로 띄워 인자 배열·stdin·stdout·stderr·종료 코드를 그대로 넘긴다. 타임아웃은 없다. 첫 신호(SIGINT·SIGTERM·SIGHUP)는 자식에게 SIGTERM으로 전달하고, 자식이 끝난 뒤 reels가 `INTERRUPTED`(writeOutcome unknown)를 출력한다.

자식에게는 `REELS_CLI`를 넘긴다. 이 CLI를 다시 부르는 argv 접두사의 JSON 배열이다(예: `["…/Reels Dashboard","…/cli/reels.mjs"]`). Electron으로 실행 중이면 `ELECTRON_RUN_AS_NODE=1`도 환경에 그대로 남아 있으니, 자식은 `[...JSON.parse(REELS_CLI), "create-blog-comment", "--input", "-"]`처럼 쓰면 된다(2단계 댓글 기록용).

## 명령 (outreach.py와 대응)

| Bun | Python | 출력 |
|---|---|---|
| `init` | `outreach.py init` | `{"db", "schema_version"}` |
| `ingest [--file <json\|->]` | `outreach.py ingest` | `{"messages_new", "posts_new", "without_post", "short_links"}` |
| `candidates [--unscored] [--limit N]` | `outreach.py candidates` | `{"total", "candidates": [...]}` |
| `score [--file <json\|->]` | `outreach.py score` | `{"scored"}` |
| `select --post-url URL` | `outreach.py select` | `{"action_id", "post_url", "blog_id"}` |
| `result`(별칭 `finish`) `--action-id ID --result R [--comment-file F] [--neighbor-status S] [--note T]` | `outreach.py result` | `{"action_id", "action_result"}` |
| `neighbor --blog-id ID --status S` | `outreach.py neighbor` | `{"blog_id", "neighbor_status"}` |
| `export posts\|actions` | `export.py posts\|actions` | 뷰 한 행당 JSON 한 줄(읽기 전용 연결) |
| `start <예약 시각\|manual\|dry-run>` | `run.py start` | 평문 한 줄(평가표면 JSON 한 줄) |
| `vote <토큰> <점수들...>` | `run.py vote` | 평문 한 줄 |
| `neighbor-sync [--dry-run] [--from-file F]` | `neighbor_sync.py` | `{"ok": true, "dry_run", "complete", "seen", "changes", "to_none", "to_requested", "note"}` 한 줄, 실패는 `{"ok": false, "error"}` + exit 1 |

- 공통 옵션 `--db`(또는 `REELS_OUTREACH_DB`), `--comments`(기본 `<profile>/blog-comments.json`). DB 기본 경로는 `<profile>/blog-outreach/outreach.sqlite`이고 `<profile>`은 `REELS_USER_DATA` 또는 `~/Library/Application Support/Reels Dashboard`다. 새로 만드는 폴더는 0700, 파일은 0600.
- 출력은 Python의 `json.dumps(ensure_ascii=False)`와 같은 바이트다(`", "`·`": "` 구분자, REAL 열은 `9.0`처럼 실수 표기). 성공 `{"ok": true, "data": …}`, 거절 `{"ok": false, "error": "<Python 예외 이름>: <메시지>"}` + exit 1, 인자 오류는 stderr에 usage + exit 2.
- 인자 규칙은 argparse와 같다(`--opt=값`, 고유 접두사 축약, 마지막 값 우선). 차이 하나: 공통 옵션을 명령 뒤에도 받는다(`init --db X`). Python은 명령 앞만 받는다.
- 댓글 이력은 앱의 `blog-comments.json`을 직접 읽는다(쓰지 않는다). 초안 제외, 파일이 없으면 빈 이력, 깨졌으면 실패.


## 예약 실행 (start · vote, run.py와 대응)

- `start <예약 시각>`: 회차(KST 정각·30분, 30분 안)가 아니면 `예약 회차 밖이거나 테스트 입력으로 건너뜀`을 출력하고 DB·외부 서비스에 접근하지 않는다(`start dry-run`이 이 경로). 회차면 게이트 확인 → 0~5분(서로이웃 200명 이후 0~30분) 분산 대기 → 지정 방 최근 2시간 수집(`agent-kakaotalk message list -n N <방>`, N은 100부터 두 배씩 최대 6400) → 적재 → 점수 없는 공개 글 미리보기(6개 동시, 한 번 재시도, 404·410·리다이렉트는 건너뜀) → 평가표 JSON 또는 바로 선정. `manual`은 분산 없이 지금 기준으로 같은 일을 한다.
- `vote <토큰> <점수들>`: `workflow-pending/vote-<24hex>.json`(slot·urls·pending, 0600, 2시간 유효, 하루 지난 파일 정리)을 한 번만 쓴다. 점수는 `[0-5][0-5][EHA]`, `00E`는 `00H`로 바꾼다. 기존 점수는 덮지 않는다.
- 게이트(같은 `BEGIN IMMEDIATE` 안에서 다시 확인): 서로이웃 200명 전에는 30분 회차마다 1건, 보낸 신청 대기 20명 이상이면 대기. 200명 이후에는 KST 12·14·16·18·20·22시, 하루 5건, 2시간에 1건. `skipped`(네이버에서 아무것도 안 함)는 횟수에 넣지 않는다.
- 선정 뒤 Aside(`aside --permission full-access exec --profile … -m <모델> <지시>`, 계정은 CLI 기본값)가 글 하나를 처리하고, 마지막 JSON 줄만 결과로 읽는다. 댓글은 재열기·작성자·전문 일치가 모두 확인될 때만 완료로 보고, 확인이 안 되면 읽기 전용 재확인을 한 번 더 한다. 확인된 댓글만 `reels create-blog-comment --input -`로 앱에 기록한다(`REELS_CLI` → `~/.local/bin/reels`). Aside가 손대지 않고 끝낸 글은 제외(`filtered`)하고 다음 후보로, 한 회차에 최대 3건.
- 출력은 run.py와 같다. 멈춤(`Stop`)은 그 문구 + exit 1, 예상 밖 오류는 DB 폴더 `workflow-errors.log`에 스택을 남기고 `처리 중단 (<예외>: <메시지 120자>). 상세: <로그>. 자동 재시도 금지.` + exit 1.
- Aside가 실패하면(0이 아닌 종료, 마지막 줄 JSON 해석 실패, 재확인 예외) `workflow-errors.log`에 한 블록을 남긴다: `stage=실행|해석|확인 exit=<코드> error=<예외>: <메시지>`, 이어서 `stdout 끝:`·`stderr 끝:`에 각 500자까지만. 명령줄(지시문 전문)은 남기지 않고, Aside 프로필·블로그 ID와 알고 있는 댓글 문구는 `[…]`로 가린다. 기록에 실패해도 실행 결과는 바뀌지 않는다.
- 402(크레딧 부족)는 **시작 전 실패가 확인될 때만** 인정한다: stdout이 비어 있고(배너·페이지 문구·세션 줄·모델 출력이 하나도 없음), stderr의 CLI 자신의 오류 줄(`Error:`·`aside:`·`fatal:`·`402`/`Payment Required`로 시작하는 줄)에 `402`·`Payment Required`·`insufficient credits` 따위가 있을 때다. 두 스트림은 따로 판정하고 stdout 문구는 페이지 내용일 수 있어 증거로 쓰지 않는다. stdout에 무엇이든 있거나, 오류 줄 모양이 아니거나, `created new session:` 줄이 있으면 확인 불가로 보고 지금처럼 `unknown` + 재시도 없음으로 둔다(중복 댓글 방지). 확인될 때만 `fallbackModel`로 **한 번** 다시 실행하며, 결과 note에 `· 402 후 <모델> 재시도`를 붙인다.
- 모델 전환 파일(`asideModelFile`)은 토큰 관리자가 다른 도구와 함께 쓰므로 이식본이 고쳐 쓰지 않는다. 402 뒤 대체 모델은 **그 실행에만** 적용되고, 다음 실행은 다시 파일의 `current`로 시작한다.

## 주간 이웃 동기화 (neighbor-sync, neighbor_sync.py와 대응)

- Aside가 이웃관리의 서로이웃 목록과 보낸 신청 목록을 읽기 전용으로 끝까지 읽고 마지막 `{"mutual"…` JSON 줄을 남긴다. `--from-file`이면 저장된 출력을 쓰고 Aside를 부르지 않는다.
- 서로이웃은 `mutual`, 보낸 신청은 `requested`(서로이웃과 겹치면 뺀다)로 올린다. 두 목록을 끝까지 읽었고(`complete: true`) 보인 총수가 맞을 때만, 목록에 없는 `requested`·`mutual`을 `none`으로 내린다.
- `--dry-run`은 바뀔 내용만 출력한다. 원본처럼 DB는 연다(없으면 만든다).
- Aside 호출에는 `naverBlogId`·`asideProfile`·`asideModelFile` 설정이 필요하다(없으면 `ValueError: 설정 누락 …`). 타임아웃 30분. 읽기만 하므로 402면 `fallbackModel`로 한 번 다시 부른다(같은 확인 규칙, `workflow-errors.log`에 한 줄).

### 설정 (workflow-config.json)

카카오톡 방·블로그 ID·Aside 계정처럼 운영에만 있는 값은 저장소에 두지 않고 DB 폴더의 `workflow-config.json`(또는 `REELS_OUTREACH_CONFIG`)에서 읽는다. 값은 현행 `run.py` 상단 상수와 같게 넣는다.

```json
{
  "kakaoRoom": "<run.py ROOM>",
  "naverBlogId": "<Aside 지시·댓글 작성자 확인에 쓰는 네이버 블로그 ID>",
  "asideProfile": "<run.py PROFILE>",
  "asideModelFile": "<토큰 관리자의 aside-model.json 경로>"
}
```

- Aside는 `--account`를 넘기지 않고 CLI의 기본 계정을 쓴다. 예전 `workflow-config.json`에 `asideAccount`가 남아 있어도 읽지 않고 그대로 두니 오류가 나지 않는다(지우지 않아도 된다).
- 선택: `kakaoCli`(기본 `/opt/homebrew/bin/agent-kakaotalk`, 환경변수 `REELS_OUTREACH_KAKAO`), `asideCli`(기본 `~/.local/bin/aside`, `REELS_OUTREACH_ASIDE`), `fallbackModel`(기본 `openai-codex/gpt-6.2-sol`).
- `-m` 모델은 실행마다 `asideModelFile`의 `current`를 읽고, 못 읽으면 `fallbackModel`(run.py와 같은 규칙).
- `start`(회차 안)·`manual`·`vote`는 필요한 값이 없으면 아무것도 하기 전에 `설정 누락: <키들> (<파일>)`로 멈춘다. `start dry-run`은 설정이 없어도 된다.

### 주입 지점 (테스트)

`workflow.ts`의 `Deps`로 외부 효과를 모두 바꾼다: 프로세스 실행(`exec`), 공개 글 읽기(`httpGet`), 시계(`now`, 저장 시각은 `db.ts`의 `clock.now`), 난수(`randrange`), 대기(`sleep`), 평가표 토큰(`tokenHex`), reels argv(`reels`). CLI에서는 실행 파일 경로를 `REELS_OUTREACH_KAKAO`·`REELS_OUTREACH_ASIDE`·`REELS_CLI`로 바꿀 수 있다.

## OpenBot 워크플로우 교체 (전환 메모)

워크플로우 자체는 이 저장소에서 바꾸지 않는다. 바꿀 때는 명령 문자열만 교체한다(출력이 같아서 블로그 인턴 지시와 알림은 그대로 둔다).

| 현행 (OpenBot 공유 폴더의 Python) | 교체 |
|---|---|
| `run.py start <예약 시각>` | `reels blog-outreach start <예약 시각>` |
| `run.py vote <토큰> <점수들>` | `reels blog-outreach vote <토큰> <점수들>` |
| `neighbor_sync.py [--dry-run] [--from-file F]` (월요일 09시 흐름) | `reels blog-outreach neighbor-sync [--dry-run] [--from-file F]` |

준비:
1. 이 커밋이 `main`에 머지되고 `reels`(`~/.local/bin/reels` 또는 앱 번들 CLI)가 `blog-outreach start`를 아는 빌드여야 한다. `reels blog-outreach start dry-run`이 `예약 회차 밖이거나 테스트 입력으로 건너뜀`을 출력하고 exit 0이면 된다.
2. DB 폴더(`<profile>/blog-outreach/`)에 `workflow-config.json`을 만들고 `run.py` 상단 상수(방·계정·프로필·모델 스위치 경로)와 같은 값을 넣는다(위「설정」). bun이 `REELS_BUN`·`PATH`·`~/.bun/bin/bun` 중 하나에 있어야 한다.
3. 대기 중인 평가표가 없을 때(`workflow-pending/`에 2시간 안의 `vote-*.json` 없음) `start`와 `vote`를 함께 바꾼다.

`neighbor-sync`는 start·vote와 따로 바꿔도 된다(상태를 남기지 않는다). 바꾸기 전에 `--dry-run`으로 두 쪽 출력을 비교해 볼 수 있다.

롤백: 워크플로우 명령을 `run.py start`·`run.py vote`·`neighbor_sync.py`로 되돌린다. DB·`workflow-pending/vote-*.json`·`workflow-errors.log`는 형식과 위치가 같아서 상태가 그대로 이어진다(한쪽이 만든 평가표를 다른 쪽이 받아도 되지만, 바꿀 때는 위 3번처럼 쌍으로 바꾼다). `workflow-config.json`은 Python이 읽지 않으니 남겨 둬도 된다.

## 구조

- `db.ts`: `Db` 인터페이스(위치형 `?`, exec/run/get/all), 경로 규칙, `BEGIN IMMEDIATE` 트랜잭션, 마이그레이션 적용. `migrations.ts`: Python `migrations/*.sql`의 바이트 동일 사본(번들 내장).
- `bun-sqlite.ts`: 유일한 Bun 전용 파일. `busy_timeout 10000`, `foreign_keys ON`. 다른 드라이버(`node:sqlite`)를 붙일 때는 이 파일 하나만 더 만들면 된다.
- `outreach.ts`: 업무 로직(런타임 중립). `command.ts`: 인자·출력. `pyjson.ts`: Python식 JSON. `cli.ts`: Bun 진입점.
- `workflow.ts`: `run.py` 이식(start·vote, 게이트, Aside 결과 해석). `neighbor-sync.ts`: `neighbor_sync.py` 이식. `html-preview.ts`: `run.py`의 `Preview`와 그것이 쓰는 만큼의 `html.parser`. `pystr.ts`: Python 문자열 규칙(공백, 코드 포인트 길이·자르기, splitlines, repr).
- 빌드: `npm run build:desktop`이 `dist-cli/blog-outreach.js`를 만든다(`bun build --target bun`, bun이 없으면 esbuild로 같은 단일 파일). 앱 패키지에는 `Resources/cli/blog-outreach.js`로 들어간다.

## 검사

```sh
npm run test:blog-outreach   # tsc -p pipelines/blog-outreach-bun && bun test --timeout 60000 pipelines/blog-outreach-bun
```

- `outreach.test.ts`: `test_outreach.py`의 모든 시나리오와 URL·시각·JSON·인자 규칙, 내장 SQL과 Python 파일의 동일성(파일이 있을 때).
- `compat.test.ts`: Python이 만든 DB를 Bun이 이어 쓰고 그 반대도 하면서 `candidates`·거절·`export` 출력이 바이트 단위로 같은지 본다. Python은 `REELS_TEST_PYTHON` 또는 `~/.local/share/automation-python/runtime/bin/python3`, 없으면 건너뛴다.
- `workflow.test.ts`: `run.py`의 `test_run.py` 17개 시나리오 전부와 이식본 자체 경우(아래 표). 가짜 실행기·가짜 HTTP만 쓴다.
- `workflow-compat.test.ts`: 같은 가짜 카톡·Aside·reels 실행 파일, 같은 공개 페이지, 같은 시계로 `run.py`(test_run.py처럼 모듈 상수를 바꾸는 하네스를 임시 폴더에 써서 실행, run.py는 읽기만)와 이식본을 돌려 출력·Aside 지시문·Dashboard 기록 입력·DB 행이 같은지 본다. 공개 페이지 파서 결과도 표본 HTML로 대조한다. `run.py` 위치는 `REELS_TEST_WORKFLOW_DIR`(기본 `~/OpenBot/Shared/blog-outreach`), 없으면 건너뛴다.

| test_run.py | workflow.test.ts |
|---|---|
| `test_outside_slot_and_dry_no_access` | outside slot and dry run have no access |
| `test_collect_scope_and_paging` | collect scope and paging |
| `test_public_video_metadata` | public video metadata |
| `test_excerpt_uses_article_paragraphs` | excerpt uses article paragraphs |
| `test_terminal_reset_in_aside_output` | terminal reset in Aside output |
| `test_entire_flow_with_isolated_commands` | entire flow with isolated commands |
| `test_cap_includes_failed_makeup_and_same_day` | cap includes failed makeup and same day |
| `test_boost_mode_30min_until_200_mutual_or_20_pending` | boost mode every 30 minutes until 200 mutual or 20 pending |
| `test_duplicate_starts_reserve_once` | duplicate starts reserve once (두 bun 프로세스가 같은 순간에 선점) |
| `test_out_of_window_and_dashboard_exclusions` | out of window and dashboard exclusions |
| `test_hold_does_not_visit_and_incomplete_grades_rejected` | hold does not visit and incomplete grades are rejected |
| `test_invalid_aside_output_stays_unknown` | invalid Aside output stays unknown |
| `test_reply_needs_reload_author_and_exact_text` | reply needs reload, author and exact text |
| `test_reply_timestamp_is_optional` | reply timestamp is optional |
| `test_existing_neighbors_not_selected` | existing neighbors are not selected |
| `test_partial_and_inconsistent_aside_result` | partial and inconsistent Aside result |
| `test_iso_z_timestamps_parse_cleanly` | ISO Z timestamps parse cleanly |
| (이식본 추가) | 미확인 댓글 재확인·Dashboard 기록 실패, Aside가 손대지 않은 글 제외 후 다음 후보, Aside 실행 실패, 평가표 파일·일회성·만료·정리·오류 로그, 미리보기 재시도·404·리다이렉트, 수집 실패 경로, 분산 대기·늦은 깨어남·manual·200명 이후 시간대, 설정 누락, 지시문, 숫자·HTML 규칙 |
- `neighbor-sync.test.ts`: 목록 줄 해석(마지막 줄, ANSI, 총수 불일치, 잘못된 ID), 파일 입력 상태 갱신, 불완전한 읽기·dry run, 가짜 Aside 호출·실패·설정 누락, CLI 출력. `neighbor-sync-compat.test.ts`: `neighbor_sync.py`와 이식본이 같은 저장 출력(`--from-file`, dry run 포함)으로 같은 DB 사본을 갱신해 출력·종료 코드·상태가 같은지 본다(Aside는 부르지 않는다).
- 타입: 저장소 tsconfig 밖에 있어 `npm run typecheck`에 들어가지 않는다. `bun-env.d.ts`에 쓰는 만큼의 `bun:sqlite`·`bun:test` 선언을 두고 저장소의 `tsc`로 검사한다.

## 알려진 차이

- `message_id`가 실수(`1.0`)나 객체면 Python `str()`과 문자열이 달라 메시지 해시가 다를 수 있다. 정수는 안전 범위(2^53 미만, 그리고 1e16 미만)일 때만 같다. 더 큰 정수를 JSON **숫자**로 넣으면 JavaScript Number로 읽혀 지수 표기·정밀도 손실이 생기고, `start` 수집은 `카톡 메시지 ID 오류`로 멈추며 `ingest`는 Python과 다른 해시로 적재한다. `agent-kakaotalk`는 `log_id`를 문자열로 내므로 운영 수집 경로에는 해당하지 않는다. 큰 ID는 문자열로 넣는다.
- 시각 파싱은 `datetime.fromisoformat`의 흔한 형식(확장·기본형, 소수 초, `Z`·`±HH[:MM[:SS]]`)만 받는다. 주 단위 날짜(`2026-W48-1`) 등은 거절한다.
- JSON 입력의 `NaN`·`Infinity` 리터럴은 Python은 읽고 Bun은 거절한다.
- `neighbor-sync`: neighbor_sync.py가 잡지 않던 예외(SQLite 오류 등)도 `{"ok": false, "error"}` 줄로 낸다. `mutual_total_shown`이 `3.0`처럼 실수 표기면 Python은 정수가 아니라 보고 비교하지 않지만 이식본은 3과 비교한다.
- `start`·`vote`: run.py가 잡지 않던 예외(AttributeError·IndexError 등, Python은 traceback만 남기고 exit 1)도 같은 `처리 중단 …` 줄과 로그로 처리한다. Python 예외 이름은 같게 맞추지만 JSON 해석 오류의 메시지 문구는 런타임마다 다르다.
- 공개 페이지 파서는 `run.py`가 읽는 범위(태그·속성·본문·script/style 원문)만 따른다. 이름 있는 문자 참조는 블로그 글에 흔한 것만 알고, 나머지는 그대로 둔다. 요청은 urllib과 같은 `User-Agent`로 보낸다.
- 운영 값(방·블로그 ID·Aside 계정·프로필·모델 스위치 경로)은 코드 상수가 아니라 `workflow-config.json`에서 읽는다(공개 저장소라서).
- 그대로 옮긴 run.py 한계 두 가지(이식본에서도 고치지 않음):
  - 200명 미만 모드의 회차 중복 검사는 `selected_at`이 `[회차, 회차+30분)` 안인지만 본다. 평가표는 2시간 유효하고 선점에는 실제 vote 시각이 기록되므로, 같은 회차의 서로 다른 평가표 두 장을 회차+30분 뒤에 각각 vote하면 두 건이 선점된다(중복 start로 평가표가 두 장 나온 경우).
  - 중단 신호: `reels`는 SIGTERM을 bun 자식에게만 넘기고, bun은 실행 중인 Aside·카톡·reels 하위 프로세스를 끝내지 않는다. run.py가 SIGTERM을 받을 때와 같다. 선점은 pending으로 남아 재선정은 막히지만, 하위 실행기는 계속 돌 수 있다.
- 그대로 옮긴 run.py 동작 하나: `manual`은 첫 게이트에서만 시간대 규칙을 건너뛰고, 선점(`select_slot`) 안의 재확인은 일반 규칙이라 서로이웃 200명 이후 정각이 아닌 manual 실행은 수집 뒤 `기본 예약 시간대만 실행`으로 끝난다.
- run.py에 없던 것(이식본에서 더한 것): Aside가 실패한 자리(실행·해석·확인)와 출력 끝을 `workflow-errors.log`에 남기고, 모델 세션 전에 확인된 402면 `fallbackModel`로 한 번 재시도한다(위 「예약 실행」). 로그에는 프로필·블로그 ID·알고 있는 댓글 문구를 가려 넣고 명령줄은 넣지 않는다. `asideModelFile`은 고쳐 쓰지 않는다.
- Aside 호출 인자: run.py는 `--account`를 넘기고 이식본은 넘기지 않는다(CLI 기본 계정). 둘 다 `--profile`·`-m`을 쓰고, 이식본만 `--permission full-access`를 하위 명령 앞에 붙인다(저장소 소유자의 상시 지침, `exec` 뒤면 exit 0으로 실패 · `src/features/scheduler/model/handoff.ts`). `handle()`의 본 호출·재확인과 `neighbor-sync`가 모두 같다. `workflow-compat`은 기록된 Aside 인자에서 이 두 차이만 빼고 비교한다.
