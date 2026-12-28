# 블로그 이웃 소통 (Bun · bun:sqlite)

`pipelines/blog-outreach`(Python)의 기록 계층과 OpenBot 예약 실행기를 Bun으로 옮긴 것이다. SQLite 스키마 3에서 7일 블랙리스트·대기 인원 제외가, 스키마 4에서 선정 행의 회차(`actions.slot`)가 추가됐다. 스키마 5부터 공감·댓글·서이추는 시작 경로와 상관없이 `actions` 한 표에 쌓인다: `origin`이 `outreach`(이 CLI)·`incoming_comment`(받은 댓글 답방)·`neighbor_request`(받은 서이추 수락 답방)·`manual`(직접 단 댓글)이다. 뒤의 셋은 이 CLI 밖의 스크립트가 쓰며, 글 없이 보낸 서이추는 `post_url`이 비어 있다. 관계가 처음 시작된 경로는 저장하지 않고 뷰 `blog_origins`·`analytics_blogs`가 가장 이른 접촉으로 계산한다. 이웃 소통만 셀 때는 `origin = 'outreach'` 조건을 붙인다. 이전 Python 스크립트는 스키마 3 기능이 없으므로 실행기로 되돌리지 않는다. 기록 명령(`init`~`export`)은 DB만 사용하고 네이버·카카오톡에 아무것도 보내지 않는다. `start`·`vote`는 예약 실행이라 카카오톡 방을 읽고, 공개 글을 내려받고, Aside에 글 하나를 맡긴다.

## 실행

```sh
reels blog-outreach <command> [options]           # 설치본·번들: dist-cli/blog-outreach.js를 bun으로 실행
bun pipelines/blog-outreach-bun/cli.ts <command>  # 저장소에서 직접
```

`reels blog-outreach`는 Node CLI builtin(`src/agent/cli/offline/blog-outreach.ts`)이다. bun을 `REELS_BUN` → `PATH` → `~/.bun/bin/bun` 순으로 찾고(없으면 `BUN_NOT_FOUND`, exit 11), 실행 중인 `reels.mjs` 옆의 `blog-outreach.js`(개발 실행이면 이 폴더의 `cli.ts`)를 자식 프로세스로 띄워 인자 배열·stdin·stdout·stderr·종료 코드를 그대로 넘긴다. 타임아웃은 없다. 첫 신호(SIGINT·SIGTERM·SIGHUP)는 자식에게 SIGTERM으로 전달하고, 자식이 끝난 뒤 reels가 `INTERRUPTED`(writeOutcome unknown)를 출력한다.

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
| `export posts\|actions\|blacklist` | 분석·이웃 블랙리스트 뷰 | 뷰 한 행당 JSON 한 줄(읽기 전용 연결) |
| `start <회차 시각\|manual\|dry-run>` (또는 `--at`·`--scheduled-at <값>`, 둘 이상 주면 exit 2; `--no-jitter`는 받기만 하고 무시) | `run.py start` | 평문 한 줄(평가표면 JSON 한 줄) |
| `vote <토큰> <점수들...>` | `run.py vote` | 평문 한 줄 |
| `neighbor-sync [--dry-run] [--from-file F] [--only IDS] [--lock-wait-min N]` | `neighbor_sync.py` | `{"ok": true, "dry_run", "complete", "seen", "changes", "to_none", "to_requested", "note"}` 한 줄, 실패는 `{"ok": false, "error"}` + exit 1 |

- 공통 옵션 `--db`(또는 `REELS_OUTREACH_DB`), `--comments`(기본 `<profile>/blog-comments.json`). DB 기본 경로는 `<profile>/blog-outreach/outreach.sqlite`이고 `<profile>`은 `REELS_USER_DATA` 또는 `~/Library/Application Support/Reels Dashboard`다. 새로 만드는 폴더는 0700, 파일은 0600.
- 출력은 Python의 `json.dumps(ensure_ascii=False)`와 같은 바이트다(`", "`·`": "` 구분자, REAL 열은 `9.0`처럼 실수 표기). 성공 `{"ok": true, "data": …}`, 거절 `{"ok": false, "error": "<Python 예외 이름>: <메시지>"}` + exit 1, 인자 오류는 stderr에 usage + exit 2.
- 인자 규칙은 argparse와 같다(`--opt=값`, 고유 접두사 축약, 마지막 값 우선). 차이 하나: 공통 옵션을 명령 뒤에도 받는다(`init --db X`). Python은 명령 앞만 받는다.
- 댓글 이력은 앱의 `blog-comments.json`을 직접 읽는다(쓰지 않는다). 초안 제외, 파일이 없으면 빈 이력, 깨졌으면 실패.


## 예약 실행 (start · vote)

2026-11-30부터 이 Bun 실행기가 정본이다. Python `run.py`·`neighbor_sync.py`는 더 갱신하지 않고 비교 기준에서도 뺐다. 아래에서 run.py를 언급하는 곳은 이식 당시의 출처다.

- **언제 돌지는 트리거가 정한다(2026-12-12).** 회차 간격·시각, 분산 대기, 서로이웃 3000명 이후 시간대(KST 12~22시 짝수 정각)·하루 5건은 실행기(`side/blog/scripts/rosy-scheduled-runner.mjs`와 `rosy-schedule.json`)가 판단하고, 이 CLI는 받은 회차를 바로 처리한다. CLI에 남은 것은 양 상한(보낸 신청 대기 100명)과 중복 방지(회차당 1건, 제외 블로그, 평가표 일회성)다.
- `--no-jitter`: 이전 실행기와의 호환을 위해 받기만 하고 아무 일도 하지 않는다. `start`는 대기하지 않는다.
- `start <회차 시각>`: 시간대가 있는 ISO 8601 시각이면 어느 분이든 회차다(분 단위로 내림). 형식이 아니면(`start dry-run`, 시간대 없는 값) `슬롯 형식이 아니거나 테스트 입력으로 건너뜀`, 미래 시각이거나 2시간(평가표 유효 시간) 지난 시각이면 `슬롯 유효 시간(2시간) 밖으로 건너뜀`을 출력하고 DB·외부 서비스에 접근하지 않는다. 2시간은 만들자마자 만료될 평가표에 채점을 쓰지 않기 위한 입력 검증이다. 회차면 게이트 확인 → 지정 방 최근 2시간 수집(`agent-kakaotalk message list --from <구간 시작 5분 전의 log_id> -n 100000 <방>`: 그 ID부터 최신까지 한 번에 읽는다. `--from` 없이 부르면 CLI가 방의 가장 오래된 보관 메시지부터 50페이지(약 4,000건, 사흘 전)까지만 읽어 최신 메시지에 닿지 못한다. `log_id`의 상위 비트(`>> 23`)가 1320937200000 기준 ms 송신 시각이라는 관측 규칙을 쓰므로, 받은 모든 행의 ID 시각이 `sent_at`과 1분 넘게 어긋나면 `카톡 메시지 ID 규칙 불일치`로 멈춘다. 구간이 비면 12시간 전 ID부터 최신 1건을 읽어 그 메시지가 구간보다 이전일 때만 빈 구간으로 보고, 아니면 `카톡 수집 구간 확인 불가`로 멈춘다) → 적재 → 점수 없는 공개 글 미리보기(6개 동시, 한 번 재시도, 404·410·리다이렉트는 건너뜀) → 평가표 JSON 또는 바로 선정. `manual`은 지금(분 단위)을 회차로 같은 일을 한다.
- `vote <토큰> <점수들>`: `workflow-pending/vote-<24hex>.json`(slot·urls·pending, 0600, 2시간 유효, 하루 지난 파일 정리)을 한 번만 쓴다. 점수는 `[0-5][0-5][EHA]`, `00E`는 `00H`로 바꾼다. 기존 점수는 덮지 않는다.
- 게이트(같은 `BEGIN IMMEDIATE` 안에서 다시 확인): 보낸 신청 대기 100명 이상이면 대기(`PENDING_CAP`, 2026-12-10 20명→30명, 2026-12-11 100명으로 올림. 2026-12-12부터 서로이웃 수와 관계없이 모든 회차에 적용), 같은 회차(`actions.slot`이 같은 값)에 선정이 있으면 `이미 처리한 회차`. 회차 비교는 선정 시각이 아니라 저장한 회차 값이라, 같은 회차의 평가표 여러 장을 2시간 안 어느 때 vote해도 1건이다. `skipped`(네이버에서 아무것도 안 함)는 횟수에 넣지 않는다. 스키마 4 전 행은 `slot`이 비어 있어 비교에 들어가지 않는다.
- 보낸 신청은 `request_sent_at`을 기록한다. 신청 후 7일이 지나도 `requested`인 계정은 다음 후보 선정·한도 확인 때 `blacklisted_at`과 사유를 기록해 블랙리스트에 넣는다. DB 행과 관계 이력은 보존하고, 후보·대기 집계에서는 영구 제외한다. 블랙리스트는 주간 이웃 동기화가 상태를 바꿔도 해제하지 않는다. 한도는 100명이며(2026-12-11 30명에서 올림), 블랙리스트된 신청은 대기 인원에서 빠진다. `export blacklist`로 현재 목록을 읽는다.
- 공감 규칙: 하트가 처음부터 켜져 있으면 이미 소통한 글로 보고 아무것도 하지 않는다(`like_was_on_initially`). 처음 꺼진 경우에만 댓글 → 공감 → 서이추 순서로 한다. `공감 완료`는 최초 꺼짐, 클릭 1회(`like_clicked`), 다시 연 뒤 켜짐(`like_visible_after_reload`)이 모두 있을 때만이고, 불확실하면 `확인 필요`로 두고 다시 누르지 않는다.
- 선정 뒤 Aside(`aside --permission full-access exec --profile … -m <모델> <지시>`, 계정은 CLI 기본값)가 글 하나를 처리하고, 마지막 JSON 줄만 결과로 읽는다. 댓글은 재열기·작성자·전문 일치가 모두 확인될 때만 완료로 보고, 확인이 안 되면 읽기 전용 재확인을 한 번 더 한다. 확인된 댓글만 `reels create-blog-comment --input -`로 앱에 기록한다(`REELS_CLI` → `~/.local/bin/reels`). Aside가 손대지 않고 끝낸 글은 제외(`filtered`)하고 다음 후보로, 한 회차에 최대 3건.
- 출력은 run.py와 같다. 멈춤(`Stop`)은 그 문구 + exit 1, 예상 밖 오류는 DB 폴더 `workflow-errors.log`에 스택을 남기고 `처리 중단 (<예외>: <메시지 120자>). 상세: <로그>. 자동 재시도 금지.` + exit 1.
- Aside가 실패하면(0이 아닌 종료, 마지막 줄 JSON 해석 실패, 재확인 예외) `workflow-errors.log`에 한 블록을 남긴다: `stage=실행|해석|확인 exit=<코드> error=<예외>: <메시지>`, 이어서 `stdout 끝:`·`stderr 끝:`에 각 500자까지만. 명령줄(지시문 전문)은 남기지 않고, Aside 프로필·블로그 ID와 알고 있는 댓글 문구는 `[…]`로 가린다. 기록에 실패해도 실행 결과는 바뀌지 않는다.
- 글에 쓰는 호출(`handle()`의 본 실행)은 402여도 **다시 실행하지 않는다**: 제출한 뒤 출력이 사라진 실행과 시작 전 거절을 구별할 수 없고, Aside에는 시작 전 거절을 알리는 구조화 신호가 없다. 결과는 `unknown`, 원인은 `workflow-errors.log`에 남는다. 읽기만 하는 `neighbor-sync`만, stdout이 비어 있고 stderr의 비어 있지 않은 줄이 모두 CLI 오류 줄이며 그중에 402 표시가 있을 때 `fallbackModel`로 한 번 다시 부른다.
- 모델 전환 파일(`asideModelFile`)은 토큰 관리자가 다른 도구와 함께 쓰므로 이식본이 고쳐 쓰지 않는다. `neighbor-sync`의 402 뒤 대체 모델은 **그 실행에만** 적용되고, 다음 실행은 다시 파일의 `current`로 시작한다.

## 채점의 API 크레딧 경로 (grade, 선택 · 기본 꺼짐)

`grade <토큰>`은 평가표 한 장의 채점을 API 1회로 대신한다. **vote는 하지 않는다.** 항상 exit 0으로 JSON 한 줄을 낸다: `{"ok": true, "grades": "54E 00H"}` 또는 `{"ok": false, "fallback": "<off|no-ballot|expired|already-tried|credit|http NNN|network|bad-response|error>"}`. `ok`가 아니면 지금처럼 에이전트가 직접 채점한다.

- 켜는 조건(모두): `workflow-config.json`의 `"gradeApi": "openai"` 또는 `"claude"`(환경변수 `REELS_OUTREACH_GRADE_API`가 우선), 앱 공통 [API 크레딧](../../docs/api-credit.md)의 `blog-outreach` 기능의 공식 키(잔액 관측·10% 예비분 사전 검사는 2026-12-11에 없앴다). 켜져 있을 때 만든 평가표만 채점할 수 있다(글 카드를 평가표 파일에 함께 저장).
- 평가표 하나당 제공자 하나에 한 번만 보낸다(`graded-<토큰>` 표시). 재시도 없음. 전송 내용은 공개 글 카드(번호·제목·발췌·영상 수)와 채점 지시뿐이고 카톡 원문·계정 설정은 보내지 않는다.
- 잔액 장부는 앱과 같은 파일이며 `meeting-credit.lock`으로 두 프로세스의 예약을 직렬화한다. 설치된 앱도 이 변경을 담은 빌드여야 양쪽이 잠금을 지킨다.
- 에이전트 단계는 그대로 필요하다. 줄어드는 것은 에이전트의 채점 판단이고, 에이전트 실행 비용 자체가 없어지지는 않는다.

워크플로우 노드 지시에 넣을 문구(채점 부분만 교체):

> 이번 start의 실제 출력이 vote JSON일 때만, 먼저 CLI grade <vote 토큰>을 1회 실행한다. 출력이 ok=true면 그 grades를 그대로 써서 CLI vote <토큰> <grades>를 1회 실행하고 다시 채점하지 않는다. ok=false이거나 출력을 읽을 수 없거나 명령이 실패하면 grade를 다시 실행하지 말고, 공개 글을 직접 평가해 CLI vote <토큰> <점수들>을 1회 실행한다(맛집·릴스 두 점수가 모두 0점인 글은 00E 금지, 반드시 00H 또는 00A).

## 이웃 동기화 (neighbor-sync, neighbor_sync.py와 대응)

- Aside가 먼저 `MyBlog.naver`(내 블로그 바로가기)가 옮겨 간 주소에서 로그인된 blogId를 `account`로 읽는다. 이웃관리 화면에는 로그인 계정이 표시되지 않고, 이웃관리 주소의 `blogId`는 관리 대상이라 증거로 쓰지 않는다. 그다음 이웃관리의 서로이웃 목록과 보낸 신청 목록을 읽기 전용으로 끝까지 읽고 마지막 `{"mutual"…` JSON 줄을 남긴다. `--from-file`이면 저장된 출력을 쓰고 Aside를 부르지 않는다.
- 서로이웃은 `mutual`, 보낸 신청은 `requested`(서로이웃과 겹치면 뺀다)로 올린다. 목록에 없는 `requested`·`mutual`을 `none`으로 내리는 것은 다음이 모두 맞을 때만이다: Aside의 `complete: true`, `account`(로그인된 blogId)가 `naverBlogId`와 같음, 화면에 표시된 `mutual_total_shown`·`requested_total_shown`이 각 목록 길이와 같음. 보낸 신청 목록은 총수를 표시하지 않을 수 있어, 표시가 없고 Aside가 마지막 페이지까지 넘겼음을 확인했을 때(`requested_list_end: true`)만 읽은 개수를 그 총수로 쓴다. 표시된 총수가 있으면 그것이 우선한다. 하나라도 빠지면 올리기만 하고, 출력 `unverified`에 빠진 확인(`complete`·`account`·`mutual_total`·`requested_total`)을 적는다. neighbor_sync.py는 `mutual_total_shown`이 없어도 내렸다.
- Aside를 부르기 직전 시각 이후에 갱신된 행은 내리지 않는다. 읽는 동안 이웃 소통 회차가 새로 기록한 신청을 지우지 않기 위해서다(`--from-file`에는 시작 시각이 없어 적용하지 않는다).
- `--only a,b`: 쉼표로 준 blogId만 바꾸고 나머지는 그대로 둔다. 매일 09시 최근 신청 확인에 쓴다. 두 목록 전체를 읽는 것과 내리기 조건은 같다.
- Aside 프로필 하나를 이웃 소통과 같이 쓰므로 DB 폴더의 `aside-profile.lock`으로 겹치지 않게 한다. 잠금 규칙(온 순서 대기, 선점, 기록)은 `~/OpenBot/Shared/blog-outreach/aside_lock.py` 한 곳에 있고 `aside-lock.ts`는 그 도우미를 부른다. 도우미가 없으면 Aside를 부르지 않고 실패한다. neighbor-sync는 `--lock-wait-min`분(기본 20분, 0이면 바로 포기), 이웃 소통(`decide`)은 15분까지 차례를 기다린다. 못 얻으면 각각 `ValueError: Aside 프로필 사용 중(<주인>)`과 `Aside 프로필 사용 중(<주인>)으로 이번 회차 건너뜀`으로 끝난다. 살아 있는 주인의 잠금은 오래돼도 빼앗지 않고, 이 프로세스가 죽어도 Aside 자식이 끝날 때까지 풀리지 않는다.
- 성공 줄 끝에 `unverified`와 `to_mutual`을 더했다(neighbor_sync.py에는 없음). `checks`는 계정 검사 결과(`ok`·`missing`·`mismatch`, ID는 담지 않음), 표시된 총수와 읽은 개수, 보낸 신청 검사에 쓴 `requested_total`과 그 출처 `requested_total_source`(`shown`·`list_end`·`null`)를 남긴다.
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

`workflow.ts`의 `Deps`로 외부 효과를 모두 바꾼다: 프로세스 실행(`exec`), 공개 글 읽기(`httpGet`), 시계(`now`, 저장 시각은 `db.ts`의 `clock.now`), 대기(`sleep`), 평가표 토큰(`tokenHex`), reels argv(`reels`). CLI에서는 실행 파일 경로를 `REELS_OUTREACH_KAKAO`·`REELS_OUTREACH_ASIDE`·`REELS_CLI`로 바꿀 수 있다.

## Python 실행기 은퇴 (2026-11-30)

워크플로우는 `reels blog-outreach start|vote|neighbor-sync`를 쓴다. Python 실행기에는 schema 3(7일 블랙리스트)과 공감 판정 갱신이 이 저장소 기준으로 유지되지 않으므로 되돌림 경로로 쓰지 않는다. 문제가 생기면 이 폴더를 고쳐 `npm run test:blog-outreach` 뒤 `dist-cli/blog-outreach.js`를 다시 빌드한다.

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
- `compat.test.ts`: Python이 만든 DB를 Bun이 이어 쓰고 그 반대도 하면서 `candidates`·거절·`export` 출력이 바이트 단위로 같은지 본다. Python 원본이 `pipelines/blog-outreach/`(이 저장소에는 없다. 운영 Mac의 `~/OpenBot/Shared/blog-outreach`를 복사해 두어야 한다)에 있고 `outreach.py`·`export.py`를 돌릴 인터프리터가 `REELS_TEST_PYTHON` 또는 `~/.local/share/automation-python/runtime/bin/python3`에 있을 때만 돌고, 둘 중 하나라도 없으면 건너뛴다. `outreach.test.ts`의 내장 SQL 동일성 검사도 같은 폴더가 있어야 돈다.
- `workflow.test.ts`: `run.py`의 `test_run.py` 17개 시나리오 전부와 이식본 자체 경우(아래 표). 가짜 실행기·가짜 HTTP만 쓴다.
- `workflow-compat.test.ts`: 가짜 카톡·Aside·reels 실행 파일, 고정 공개 페이지·시계로 예약 실행 전체를 돌려 출력·Dashboard 기록 입력·DB 행·공개 페이지 파서 결과를 고정 기대값과 비교한다. Python은 필요 없다.

| test_run.py | workflow.test.ts |
|---|---|
| `test_outside_slot_and_dry_no_access` | outside slot and dry run have no access |
| `test_collect_scope_and_paging` | collect scope and paging |
| `test_public_video_metadata` | public video metadata |
| `test_excerpt_uses_article_paragraphs` | excerpt uses article paragraphs |
| `test_terminal_reset_in_aside_output` | terminal reset in Aside output |
| `test_entire_flow_with_isolated_commands` | entire flow with isolated commands |
| `test_cap_includes_failed_makeup_and_same_day` | no hour rule or daily share in the CLI (2026-12-12에 하루 5건이 트리거로 옮겨 뜻을 바꿈) |
| `test_boost_mode_30min_until_200_mutual_or_20_pending` | the 100 pending cap holds before and after 3000 mutual neighbors (같은 날 바꿈) |
| `test_duplicate_starts_reserve_once` | duplicate starts reserve once (두 bun 프로세스가 같은 순간에 선점) |
| `test_out_of_window_and_dashboard_exclusions` | out of window and dashboard exclusions |
| `test_hold_does_not_visit_and_incomplete_grades_rejected` | hold does not visit and incomplete grades are rejected |
| `test_invalid_aside_output_stays_unknown` | invalid Aside output stays unknown |
| `test_reply_needs_reload_author_and_exact_text` | reply needs reload, author and exact text |
| `test_reply_timestamp_is_optional` | reply timestamp is optional |
| `test_existing_neighbors_not_selected` | existing neighbors are not selected |
| `test_partial_and_inconsistent_aside_result` | partial and inconsistent Aside result |
| `test_iso_z_timestamps_parse_cleanly` | ISO Z timestamps parse cleanly |
| (이식본 추가) | 미확인 댓글 재확인·Dashboard 기록 실패, Aside가 손대지 않은 글 제외 후 다음 후보, Aside 실행 실패, 평가표 파일·일회성·만료·정리·오류 로그, 미리보기 재시도·404·리다이렉트, 수집 실패 경로, 받은 회차 즉시 실행(:20·:40·3000명 이후·manual), 회차당 1건(평가표 여러 장·다른 회차), 설정 누락, 지시문, 숫자·HTML 규칙 |
- `neighbor-sync.test.ts`: 목록 줄 해석(마지막 줄, ANSI, 총수 불일치, 잘못된 ID), 파일 입력 상태 갱신, 불완전한 읽기·dry run, 가짜 Aside 호출·실패·설정 누락, CLI 출력. `neighbor-sync-compat.test.ts`: 저장 출력(`--from-file`, dry run 포함)에 대한 CLI 출력·종료 코드·저장 상태를 고정 기대값과 비교한다(Aside는 부르지 않는다).
- 타입: `npm run typecheck`가 저장소 트리 검사에 이어 `tsc -p pipelines/blog-outreach-bun`을 돌리므로 로컬 타입 검사에 함께 포함된다. `bun-env.d.ts`에 쓰는 만큼의 `bun:sqlite`·`bun:test` 선언을 두어 저장소의 `tsc`로 검사한다(bun 없이도 돈다).
- CI에서는 이 파이프라인을 검사하지 않는다. Node 쪽 `tests/unit/blog-outreach-cli.test.ts`(`npm test`, 인자·stdio·종료 코드·SIGTERM 전달)와 위 타입 검사, `test:blog-outreach`(예약 실행·이웃 동기화 시험은 Python 없이 돌고, `compat.test.ts`만 위 조건에서 skip)를 모두 Mac에서 돌린다.

## 알려진 차이

- `message_id`가 실수(`1.0`)나 객체면 Python `str()`과 문자열이 달라 메시지 해시가 다를 수 있다. 정수는 안전 범위(2^53 미만, 그리고 1e16 미만)일 때만 같다. 더 큰 정수를 JSON **숫자**로 넣으면 JavaScript Number로 읽혀 지수 표기·정밀도 손실이 생기고, `start` 수집은 `카톡 메시지 ID 오류`로 멈추며 `ingest`는 Python과 다른 해시로 적재한다. `agent-kakaotalk`는 `log_id`를 문자열로 내므로 운영 수집 경로에는 해당하지 않는다. 큰 ID는 문자열로 넣는다.
- 시각 파싱은 `datetime.fromisoformat`의 흔한 형식(확장·기본형, 소수 초, `Z`·`±HH[:MM[:SS]]`)만 받는다. 주 단위 날짜(`2026-W48-1`) 등은 거절한다.
- JSON 입력의 `NaN`·`Infinity` 리터럴은 Python은 읽고 Bun은 거절한다.
- `neighbor-sync`: neighbor_sync.py가 잡지 않던 예외(SQLite 오류 등)도 `{"ok": false, "error"}` 줄로 낸다. `mutual_total_shown`이 `3.0`처럼 실수 표기면 Python은 정수가 아니라 보고 비교하지 않지만 이식본은 3과 비교한다.
- `start`·`vote`: run.py가 잡지 않던 예외(AttributeError·IndexError 등, Python은 traceback만 남기고 exit 1)도 같은 `처리 중단 …` 줄과 로그로 처리한다. Python 예외 이름은 같게 맞추지만 JSON 해석 오류의 메시지 문구는 런타임마다 다르다.
- 공개 페이지 파서는 `run.py`가 읽는 범위(태그·속성·본문·script/style 원문)만 따른다. 이름 있는 문자 참조는 블로그 글에 흔한 것만 알고, 나머지는 그대로 둔다. 요청은 urllib과 같은 `User-Agent`로 보낸다.
- 운영 값(방·블로그 ID·Aside 계정·프로필·모델 스위치 경로)은 코드 상수가 아니라 `workflow-config.json`에서 읽는다(공개 저장소라서).
- 회차 중복: run.py에서 넘어온 한계였던 같은 회차 평가표 두 장의 중복 선점은 2026-12-12 `actions.slot` 비교로 해소했다. 기록 명령 `select --post-url`로 직접 넣은 행은 `slot`이 없어(NULL) 회차 검사에 들어가지 않는다(같은 블로그는 `excludedBlogs`가 계속 막는다).
- 그대로 옮긴 run.py 한계(이식본에서도 고치지 않음):
  - 중단 신호: `reels`는 SIGTERM을 bun 자식에게만 넘기고, bun은 실행 중인 Aside·카톡·reels 하위 프로세스를 끝내지 않는다. run.py가 SIGTERM을 받을 때와 같다. 선점은 pending으로 남아 재선정은 막히지만, 하위 실행기는 계속 돌 수 있다.
- run.py에 없던 것(이식본에서 더한 것): Aside가 실패한 자리(실행·해석·확인)와 출력 끝을 `workflow-errors.log`에 남기고, 읽기 전용 `neighbor-sync`만 402면 `fallbackModel`로 한 번 재시도한다(위 「예약 실행」). 로그에는 프로필·블로그 ID·알고 있는 댓글 문구를 가려 넣고 명령줄은 넣지 않는다. `asideModelFile`은 고쳐 쓰지 않는다.
- Aside 호출 인자: run.py는 `--account`를 넘기고 이식본은 넘기지 않는다(CLI 기본 계정). 둘 다 `--profile`·`-m`을 쓰고, 이식본만 `--permission full-access`를 하위 명령 앞에 붙인다(저장소 소유자의 상시 지침, `exec` 뒤면 exit 0으로 실패 · `src/domain/scheduler/handoff.ts`). `handle()`의 본 호출·재확인과 `neighbor-sync`가 모두 같다. `workflow-compat`은 기록된 Aside 인자에서 이 두 차이만 빼고 비교한다.
