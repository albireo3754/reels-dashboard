# 블로그 이웃 소통 기록 (Bun · bun:sqlite)

`pipelines/blog-outreach`(Python)의 기록 계층을 Bun으로 옮긴 것이다. 같은 SQLite 파일·스키마(`schema_migrations` 1·2)를 쓰고, 명령·인자·출력·상태 전이·중복 규칙이 `outreach.py`·`export.py`와 같다. 네이버·카카오톡에는 아무것도 보내지 않는다.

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

- 공통 옵션 `--db`(또는 `REELS_OUTREACH_DB`), `--comments`(기본 `<profile>/blog-comments.json`). DB 기본 경로는 `<profile>/blog-outreach/outreach.sqlite`이고 `<profile>`은 `REELS_USER_DATA` 또는 `~/Library/Application Support/Reels Dashboard`다. 새로 만드는 폴더는 0700, 파일은 0600.
- 출력은 Python의 `json.dumps(ensure_ascii=False)`와 같은 바이트다(`", "`·`": "` 구분자, REAL 열은 `9.0`처럼 실수 표기). 성공 `{"ok": true, "data": …}`, 거절 `{"ok": false, "error": "<Python 예외 이름>: <메시지>"}` + exit 1, 인자 오류는 stderr에 usage + exit 2.
- 인자 규칙은 argparse와 같다(`--opt=값`, 고유 접두사 축약, 마지막 값 우선). 차이 하나: 공통 옵션을 명령 뒤에도 받는다(`init --db X`). Python은 명령 앞만 받는다.
- 댓글 이력은 앱의 `blog-comments.json`을 직접 읽는다(쓰지 않는다). 초안 제외, 파일이 없으면 빈 이력, 깨졌으면 실패.

## 구조

- `db.ts`: `Db` 인터페이스(위치형 `?`, exec/run/get/all), 경로 규칙, `BEGIN IMMEDIATE` 트랜잭션, 마이그레이션 적용. `migrations.ts`: Python `migrations/*.sql`의 바이트 동일 사본(번들 내장).
- `bun-sqlite.ts`: 유일한 Bun 전용 파일. `busy_timeout 10000`, `foreign_keys ON`. 다른 드라이버(`node:sqlite`)를 붙일 때는 이 파일 하나만 더 만들면 된다.
- `outreach.ts`: 업무 로직(런타임 중립). `command.ts`: 인자·출력. `pyjson.ts`: Python식 JSON. `cli.ts`: Bun 진입점.
- 빌드: `npm run build:desktop`이 `dist-cli/blog-outreach.js`를 만든다(`bun build --target bun`, bun이 없으면 esbuild로 같은 단일 파일). 앱 패키지에는 `Resources/cli/blog-outreach.js`로 들어간다.

## 검사

```sh
npm run test:blog-outreach   # tsc -p pipelines/blog-outreach-bun && bun test pipelines/blog-outreach-bun
```

- `outreach.test.ts`: `test_outreach.py`의 모든 시나리오와 URL·시각·JSON·인자 규칙, 내장 SQL과 Python 파일의 동일성(파일이 있을 때).
- `compat.test.ts`: Python이 만든 DB를 Bun이 이어 쓰고 그 반대도 하면서 `candidates`·거절·`export` 출력이 바이트 단위로 같은지 본다. Python은 `REELS_TEST_PYTHON` 또는 `~/.local/share/automation-python/runtime/bin/python3`, 없으면 건너뛴다.
- 타입: 저장소 tsconfig 밖에 있어 `npm run typecheck`에 들어가지 않는다. `bun-env.d.ts`에 쓰는 만큼의 `bun:sqlite`·`bun:test` 선언을 두고 저장소의 `tsc`로 검사한다.

## 알려진 차이

- `message_id`가 실수(`1.0`)나 객체면 Python `str()`과 문자열이 달라 메시지 해시가 다를 수 있다(정수·문자열은 같다).
- 시각 파싱은 `datetime.fromisoformat`의 흔한 형식(확장·기본형, 소수 초, `Z`·`±HH[:MM[:SS]]`)만 받는다. 주 단위 날짜(`2026-W48-1`) 등은 거절한다.
- JSON 입력의 `NaN`·`Infinity` 리터럴은 Python은 읽고 Bun은 거절한다.
