# reels CLI 규칙

명령, 도구, 플래그, 오류를 **더하거나 고칠 때** 지킬 것이다. 쓰는 법은 [CLI 사용법](cli-usage.md)에 있다. 주 사용자는 사람이 아니라 에이전트다: 도움말을 한 번 읽고, 출력을 기계로 읽고, 실패하면 답에 적힌 대로 움직인다.

여기서 "도구"는 앱의 도구이고 "그 밖의 명령"은 `src/agent/cli/command.ts`의 레코드다(`autopilot`, `store`, `warehouse`, `workflow` 등). 둘 다 말하지 않는 규칙은 모두에 적용한다. `blog-outreach`의 인자는 Bun 프로그램이 읽으므로 R5와 R6은 적용하지 않는다.

규칙마다 끝의 "검사"가 실제로 막는 곳이다. 검사가 없는 규칙은 여기에 두지 않는다. 규칙보다 먼저 있던 이름은 검사 안에 예외로 적혀 있고, 그 목록은 줄어들기만 한다.

## 바꾸는 순서

1. 도구는 `src/agent/tools/groups/*`의 레코드, 그 밖의 명령은 `src/agent/cli/command.ts` 형식의 레코드만 고친다. 도움말, 자동완성, 오타 제안, `reels tools`, 실패 뒤의 안내는 모두 거기서 나온다.
2. `npm run cli:surface`로 표면 기록을 다시 만들고 diff에 의도한 줄만 있는지 본다. 병렬 브랜치를 머지할 때도 합치지 말고 다시 만든다.
3. `npm run cli:docs`로 문서의 표와 목록을 다시 만든다.
4. 절차가 달라졌으면 `skills/reels-cli`의 안내문을 손으로 고친다.

## 이름

**R1. 이름은 계약이다.** 명령, 플래그, JSON 필드는 더하기만 한다. 이름을 바꾸면 옛 이름도 별칭으로 계속 받는다 [1][2]. 검사: `tests/unit/cli-surface.test.ts`(기록과 다르면 실패), `tests/unit/cli-contract.test.ts`(저장소 밖에서 읽는 이름과 필드).

**R2. 도구 명령은 MCP 이름의 slug이고, 그 밖의 새 명령은 `<명사> <동사>`다.** 도구 정의 하나에서 CLI와 MCP를 함께 만든다 [3]. 새 도구의 이름은 `list`, `get`, `create`, `update`, `set`, `remove`, `start`, `cancel` 중 하나로 시작한다. 같은 일에는 객체가 달라도 같은 동사를 쓴다 [1]. 검사: `tests/unit/cli-rules.test.ts`.

**R3. 추측한 이름은 제안만 하고 실행하지 않는다.** 가까운 이름을 최대 셋까지 낸다. 단어 순서가 바뀐 이름도 후보다. 받아 주는 별칭은 레코드에서 나오는 것뿐이다 [1]. 검사: `tests/unit/cli-input.test.ts`, `tests/unit/cli-command.test.ts`.

## 입력

**R4. 도구의 플래그는 스키마 필드 이름에서 나온다.** 그 밖의 명령은 레코드의 옵션 이름을 쓴다. 새 이름이 같은 뜻이면 공통 이름을 쓴다: `--source-path`(입력 파일 하나), `--output-path`(결과 파일), `--date`(하루), `--limit`·`--offset`(목록), `--dry-run`. 어느 도구에나 있는 `--input`, `--input-file`, `--timeout`, `--out`, `--wait`는 필드 이름으로 쓸 수 없다. 별칭은 실제로 잘못 부른 기록이 있을 때만 더한다. 별칭도 R1의 계약이 되기 때문이다 [4][5]. 검사: `tests/unit/cli-rules.test.ts`(공통 이름), `tests/unit/reels-cli.test.ts`(예약된 이름).

**R5. 도구의 불리언 필드는 `--X`로 켜고 `--no-X`로 끈다.** 값을 붙인 `--X=false`는 거절하고 두 형식을 알려 준다 [6]. 그 밖의 명령의 스위치와 `--wait`는 기본이 꺼짐이라 `--no-X`가 없다. 거절할 때 켜려면 `--X`를 쓰고 끄려면 빼라고 알려 준다. 검사: `tests/unit/cli-input.test.ts`(모든 도구의 불리언을 양쪽으로, 레코드의 스위치를 틀린 네 형식으로).

**R6. 하나를 읽는 명령은 그 id를 플래그 없이도 받는다.** 도구는 `cli.positional`, 그 밖의 명령은 `positionals`나 필수 id 옵션의 `positional`로 선언한다. 도구의 쓰기는 플래그만 받는다 [7]. 검사: `tests/unit/cli-input.test.ts`(도구), `tests/unit/cli-rules.test.ts`(그 밖의 명령).

**R7. id와 revision은 종류를 말한다.** 도움말과 오류는 그 플래그가 어떤 id를 받고 어디서 읽는지 적는다. CLI는 revision을 대신 채우지 않는다 [8][9]. 검사: `tests/unit/cli-rules.test.ts`(헷갈린 기록이 있는 id의 종류, 모든 revision의 읽기).

**R8. 묻지 않고, 비밀을 인자로 받지 않는다.** 값이 없으면 필요한 것을 알려 주고 exit 2로 끝낸다. 터미널에서 키를 직접 묻는 것은 `autopilot connect-linear` 하나다 [1]. 검사: `tests/unit/cli-surface.test.ts`(터미널에서 부른 틀린 호출이 모두 답을 내고 끝남), `tests/unit/cli-rules.test.ts`(비밀을 받는 플래그 이름).

## 출력

**R9. stdout은 JSON 문서 하나, 한 줄이다.** 도움말과 실패도 같다. 사람용 텍스트는 `help`·`tools`·`warehouse schema`·`warehouse query`의 `--plain`과 `completion`뿐이다. 예외는 `blog-outreach` 하나로, 하위 프로그램의 출력과 종료 코드를 그대로 넘긴다. 무인 실행기가 그 문구를 읽기 때문이다 [5]. 검사: `tests/unit/cli-help.test.ts`(모든 명령의 `--help`), `tests/unit/reels-cli.test.ts`, `tests/unit/blog-outreach-cli.test.ts`.

**R10. 봉투는 `ok`, `tool`, `warnings`, `data` 또는 `error`다.** `warnings`는 할 말이 있을 때만 `data` 앞에 둔다. 잘린 미리보기에서도 보여야 한다. 검사: `tests/unit/cli-contract.test.ts`, `tests/unit/project-list.test.ts`.

**R11. 목록은 기본이 작아야 한다.** 30,000자 미만이 목표다. 넘을 수 있으면 `--limit`·`--query`·요약 보기와 전체 개수를 주고, 더 짧은 호출을 도구는 레코드의 `cli.smaller`에 적고 그 밖의 명령은 `smaller`로 돌려준다. 그 호출이 다른 보기면 그 보기가 기본값이고, 도구의 예시에도 적는다. 에이전트의 셸 도구는 약 30,000자에서 출력을 자른다 [8][10]. `list-projects`는 요약이 기본이고, 모든 필드는 `--view full`로 이름을 대고 받는다. 검사: `tests/unit/project-list.test.ts`(기본값이 요약인지, 큰 합성 프로필의 요약), `tests/unit/cli-rules.test.ts`(`reels tools` 28,000자, `cli.smaller`와 예시), `tests/unit/warehouse-cli.test.ts`(`warehouse schema`).

## 실패

**R12. 실패는 다음 행동을 말한다.** `code`는 분기용, `message`는 사람용, `retry`는 지금 할 일, `writeOutcome`은 이미 일어난 일이다. `next`는 그대로 실행할 **읽기** 명령이고, 상태를 바꾸는 명령이나 그 밖의 조언은 `hint`에만 적는다. 도구에서는 둘 다 추측하지 않고 레코드의 `failure` 선언에서 만든다 [8]. 입력이 틀렸으면 빠지거나 틀린 항목을 모두 `issues`에, 받은 값은 빼고 적는다. 검사: `tests/unit/cli-rules.test.ts`(모든 쓰기 도구에 상태 읽기나 hint가 있고, `next`가 읽기 명령인지. 코드에 직접 적은 `next`는 `tests/unit/cli-next.ts`가 소스에서 모은다), `tests/unit/warehouse-cli.test.ts`(기록 명령의 `issues`).

**R13. 바뀐 것이 없으면 `not_applied`라고 말한다.** `src/agent/tools/model/error-codes.ts`에는 던지는 곳이 모두 첫 쓰기보다 앞인 것을 읽어서 확인한 코드만 넣는다. 표에 없는 코드는 `unknown`으로 남는다. 잘못 넣으면 중복 쓰기로 이어진다. 검사: `tests/unit/cli-error-codes.test.ts`(새 코드가 표에도 제외 목록에도 없으면 실패), `tests/unit/cli-refusals.test.ts`(거절 뒤 저장소의 바이트).

**R14. 종료 코드는 `src/agent/cli/outcome.ts`에서만 정한다.** 그 아래 레이어는 오류 종류(`src/shared/lib/error-kind.ts`)만 던진다. 숫자는 큰 분류이고, 할 일은 `retry`가 정한다 [11]. 따로 실행되는 자식 프로그램만 자기 종료 코드를 가진다. 검사: `tests/unit/cli-rules.test.ts`.

## 안전

**R15. 부작용은 레코드에 적고 드러낸다.** `readOnly`, `destructive`, `openWorld`가 `reels tools`와 도움말, MCP에 같게 보인다. 이 표시는 사용자의 승인이 아니다 [12]. 결과 파일을 만들거나 바꾸는 명령은 앱의 자료를 읽기만 해도 `readOnly`가 아니다. 답으로 받은 이미지를 새 파일에 저장하는 `--out`만 예외다. 검사: `tests/unit/cli-rules.test.ts`.

**R16. 예시는 복사해도 위험하지 않아야 한다.** 쓰기 도구의 필수 선택값은 예시 값을 레코드에 직접 적고, 게시하거나 되돌리는 값을 쓰지 않는다 [1][13]. 검사: `tests/unit/cli-rules.test.ts`.

**R17. `--dry-run`은 아무것도 바꾸지 않는다.** 예외는 `publish-instagram --dry-run` 하나다. 실제로 내보내고 공유 창을 채우며, 도움말에 그렇게 적혀 있다. 새 예외는 만들지 않는다 [14]. 검사: `tests/unit/cli-rules.test.ts`.

**R18. 작업을 시작하는 명령은 다시 찾는 방법을 준다.** 응답을 잃어도 `status`나 `get-app-state`의 목록에 있어야 한다. 작업 하나로 끝을 판정할 수 있으면 `cli.wait`를 선언한다. 검사: `tests/unit/cli-rules.test.ts`, `tests/unit/cli-wait.test.ts`.

## 도움말

**R19. 도움말, 제안, 자동완성, 문서의 표는 레코드에서 만든다.** 같은 목록을 손으로 두 번 적지 않는다 [4]. 모든 플래그에는 설명이나 id의 종류가 있다. 안내문에는 직무의 절차만 적고, 모든 도구가 어느 주제에든 한 번은 나온다. 레코드를 읽는 생성 코드는 `src/agent/cli` 안에 둔다. `scripts/`는 그 레이어를 import할 수 없다. 검사: `tests/unit/cli-docs.test.ts`(문서), `tests/unit/cli-rules.test.ts`(플래그 설명), `tests/unit/reels-agent-guide.test.ts`(안내문의 명령·동작·플래그).

**R20. 새 환경 변수를 만들지 않는다.** 플래그나 저장된 설정으로 푼다([작업 흐름](agent-workflow.md)). 검사: `scripts/check-env.mjs`(`npm run check:architecture`).

## 하지 않기로 한 것

| 의견 | 결정 |
| --- | --- |
| 명령을 모두 명사·동사로 개편 | 하지 않는다. 도구 이름은 MCP와 1:1이고, 이름을 잘못 추측해 실패한 기록이 거의 없다. |
| 모든 삭제·게시에 `--dry-run`과 `--confirm` | 하지 않는다. 에이전트가 스스로 붙일 수 있어 승인이 되지 못한다. 부작용 표시와 안전한 예시로 푼다. |
| 그룹을 명령 단어로 | 하지 않는다. `reels help <그룹>`과 오류의 `next`가 목록으로 이끈다. |
| 기본 출력을 사람용으로 | 하지 않는다. JSON이 이미 공개된 계약이다. |

## 출처

1. <https://clig.dev/>
2. <https://www.docker.com/blog/whats-new-in-docker-1-13/>: 명령을 재편하면서 옛 문법을 유지했다.
3. <https://justin.poehnelt.com/posts/rewrite-your-cli-for-ai-agents/>: 도구 정의 하나에서 CLI와 MCP를 만든다.
4. <https://github.com/kubernetes/community/blob/master/contributors/devel/sig-cli/kubectl-conventions.md>
5. <https://github.com/superfly/flyctl/blob/master/internal/command/root/tree_test.go>: 공통 플래그의 이름과 타입을 테스트로 고정한다.
6. <https://git-scm.com/docs/gitcli>
7. <https://medium.com/@jdxcode/12-factor-cli-apps-dd3c227a0e46>
8. <https://www.anthropic.com/engineering/writing-tools-for-agents>
9. <https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md>: 클라이언트는 받은 resourceVersion을 그대로 돌려준다.
10. <https://code.claude.com/docs/en/tools-reference>
11. <https://github.com/superfly/flyctl/blob/master/internal/command/root/source_rules_test.go>: 종료 코드를 한 곳에서 정하게 소스 테스트로 막는다.
12. <https://modelcontextprotocol.io/specification/2026-07-28/schema>
13. <https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools>
14. <https://kubernetes.io/docs/reference/using-api/api-concepts/>
