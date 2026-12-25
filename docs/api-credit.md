# API 크레딧

OpenAI·Claude 공식 API 크레딧(개인 구독 혜택 등)을 앱의 여러 기능이 **함께** 쓰는 공통 모듈이다. 잔액 관측, 예약·정산 원장, 공식 키 조회, 10% 예비분은 크레딧 쪽(`src/backend/credit/api-credit.ts`)이 맡고, 각 기능은 기능 ID로 예약만 요청한다. 회의록도 이 크레딧에 연결된 기능 하나다.

> **호출 조건 (2026-12-11 사용자 지시 "API 키가 연결돼 있고 API가 되는지 안 되는지를 프리체크를 하지 말고 그냥 쏴. 그런 로직 다 지워버려").** 유료 호출은 **공식 키가 있으면 나간다.** 전사·회의록과 회차 전사에는 실행 스위치가 없다(2026-12-13 사용자 지시 "실행스위치 같은거 좀 빼라 … 환경변수로 인해서 짜증나게하지말고". 그 전에는 `REELS_MEETING_API_ENABLED=1`을 앱 시작 환경에 줘야 했고, 주는 곳이 없어 키가 있어도 전사가 꺼져 있었다). `✦ 추천 받기`만 Codex 경로와 API 제공자 중 하나를 고르는 값(`REELS_SUGGEST_API`)을 따로 가진다. 호출 전에 잔액 관측 유무·8일 경과·크레딧 만료·10% 예비분·`exclusiveSpend`·원장 상태를 검사하지 않는다. 되는지 안 되는지는 제공자 응답이 정한다. 잔액 관측과 예약·정산 원장은 사용량을 보기 위한 기록으로만 남고, 원장을 못 써도(잠금·폴더 권한) 호출은 나가고 그 사용만 기록에서 빠진다. 아래 본문에서 관측·예비분을 "통과해야 보낸다"고 읽히는 문장은 이 단락이 대신한다.

데스크톱 앱 왼쪽 사이드바 하단에 제공자별 잔액 링이 모든 탭에 보인다(데모·공유 웹/Sites에는 없음). 링을 누르면 콘솔에서 확인한 잔액을 입력하는 창이 열리고, 같은 창에 이 크레딧을 쓰는 기능과 기능별 사용액(입력 뒤 예약·정산 합계)이 나온다. 잔액이 없거나 호출이 꺼져 있으면 이유(잔액 미입력, 확인 후 8일 지남, 크레딧 만료, API 키 없음, 켜진 기능 없음, 10% 예비분 도달 등)를 링 옆에 붙인다.

## 연결된 기능

기능 목록의 정본은 `src/domain/credit/api-credit.ts`의 `apiCreditFeatures`다. 새 기능은 여기에 ID·이름·제공자·스위치를 추가하고 `reserveLease(provider, usd, "<기능 ID>")`로 예약한 뒤 사용량으로 `settle`한다. 기능 스위치가 꺼져 있거나 그 기능이 쓰지 않는 제공자면 예약을 거절한다.

| 기능 ID | 화면 이름 | 제공자 | 스위치 |
| --- | --- | --- | --- |
| `meeting-notes` | 전사·회의록 ([meeting-notes.md](meeting-notes.md)) | OpenAI, Claude | 없음(공식 키가 있으면 켜짐) |
| `episode-transcript` | 회차 카드 API 전사 ([production-projects.md](production-projects.md)) | OpenAI | 없음(공식 키가 있으면 켜짐) |
| `inline-suggest` | 편집기 `✦ 추천 받기` | 고른 하나 | `REELS_SUGGEST_API=openai\|claude` |
| `blog-outreach` | `reels blog-outreach grade` 채점(CLI) | 고른 하나 | CLI가 `REELS_OUTREACH_GRADE_API` 또는 설정 `gradeApi`로 스스로 판단 |

사이드바의 `호출 꺼짐`은 **이 앱 프로세스에서 켜진 기능이 하나도 호출할 수 없을 때**다. CLI 기능은 앱 스위치와 무관해 창의 기능 표에만 `CLI에서 켬`으로 보인다.

원장 줄에는 `feature`가 붙는다. 이 필드가 생기기 전 줄은 잔액 계산에는 들어가고 기능별 합계에는 안 들어간다. 파일 이름(`meeting-credit-*.json(l)`, `meeting-credit.lock`)은 회의록에서 시작한 이름을 그대로 둔다. 앱과 `reels blog-outreach` CLI 두 프로세스가 같은 파일과 잠금을 열기 때문에, 이름을 바꾸면 설치된 앱과 새 CLI가 서로 다른 원장을 쓰게 된다.

### `✦ 추천 받기` (`inline-suggest`)

데스크톱 앱에 내장된 워크플로 서버에서만, 편집기의 `✦ 추천 받기` 한 종류를 API 크레딧으로 먼저 처리할 수 있다. 기본은 꺼짐이며 끄면 기존 Codex 경로와 완전히 같다.

- **켜기:** 앱 프로세스에 `REELS_SUGGEST_API=openai` 또는 `claude`. 공식 키가 있으면 보낸다(잔액 사전 검사 없음). 같은 잔액 저널에 예약하고 사용량으로 정산한다.
- **모델:** 회의록 요약과 같은 고정 모델(`gpt-4.1-mini-2025-04-14`, `claude-haiku-4-5-20251001`). Codex 경로와 모델이 달라 문장 품질은 다를 수 있다.
- **전송 내용:** Codex 경로와 같은 프롬프트(제목, 커서 앞뒤, 주변 원고, 규칙·지침). `claude`를 고르면 원고가 Anthropic으로도 가게 된다.
- **중복·비용:** 요청마다 제공자 하나에 한 번만 보낸다. 재시도와 두 번째 제공자는 없고, 같은 요청 ID는 두 번 과금하지 않는다. 실패(HTTP 오류, 20초 초과, 읽을 수 없는 응답)면 Codex 경로로 한 번 이어 가고 10분 동안 API를 쉰다(장애 중인 제공자에 추천마다 20초 타임아웃을 기다리지 않게 하는 회로 차단이다. 잔액과는 무관하다). 실패한 요청의 예약액은 사용량을 받은 경우를 빼고 저널에 남는다. 서버가 이미 처리했을 수 있는 실패에서는 API와 Codex 양쪽에 비용이 날 수 있다. 사용자가 취소했거나 전체 제한 시간이 지나면 Codex를 시작하지 않는다.
- **조정:** `REELS_SUGGEST_API_TIMEOUT_MS`(1000–60000, 기본 20000).
- 켜짐 여부와 사용액은 사이드바 링을 눌러 기능 표에서 본다.

## 키 연결

공식 키를 연결하면 전사·회의록과 회차 전사는 바로 호출할 수 있다. 키는 Electron 메인에서만 참조하고 렌더러, 코드·문서, 공유본 및 저널에는 쓰지 않는다.

1. **구독 혜택이 실제로 들어온 공식 API 조직의 기존 키**인지 먼저 확인한다. OpenAI는 프로젝트 키(`OPENAI_API_KEY`, `sk-proj-`), Claude는 워크스페이스에 연결된 Console API 키(`ANTHROPIC_API_KEY`, `sk-ant-`)가 필요하다. 구독 로그인이 API 키를 대신하지 않는다. 호환 프록시용 키와 Claude OAuth 토큰을 사용하지 않는다.
2. 앱 프로세스의 기존 환경변수로 주거나, **이미 안전하게 관리되는** 소유자 전용 dotenv를 `REELS_API_CREDENTIALS_FILE`(옛 이름 `REELS_MEETING_CREDENTIALS_FILE`도 읽는다) 절대 경로로 가리킨다. 또는 앱에 상속된 키가 없는 제공자는 `~/.config/reels-dashboard/meeting-credentials.env`를 참조한다. 파일 모드는 `0600`이고 일반 파일이어야 하며 심볼릭 링크나 저장소 안에 비밀 파일을 두지 않는다. 파일을 명시하면 환경변수로 자동 우회하지 않는다. 호환 API 주소가 설정돼 있으면 공식 API로 그 키를 재전송하지 않는다.
3. 전사에는 더 켤 것이 없다. `✦ 추천 받기`를 API로 돌릴 때만 위 표의 값을 앱 프로세스에 준다. **설정만으로 잔액을 조회하지 않는다.**

## 잔액을 확인한 시각과 로컬 추정

잔액 링을 누르면 마지막으로 확인한 콘솔 잔액(`observedRemainingUsd`)과 시각(`observedAt`)이 나온다. 이후 사용 기록이 있으면 로컬 추정 잔액(`remainingUsd`)도 함께 표시한다. 앱은 30초마다 저장된 관측값을 다시 읽는다. 만료되거나 8일이 지난 금액은 숨긴다.

외부 수집기가 이름 없는 지급 건을 금액과 결제 주기로 식별했으면 관측 파일에 `inferredGrant: true`를 붙일 수 있다. 링과 입력창에 구독분 추정임을 표시하고 새로 직접 입력하면 이 표시가 사라진다. 이 값은 호출 여부에 영향을 주지 않는다. [OpenAI Credit grants](https://platform.openai.com/settings/organization/billing/credit-grants)와 [Claude Billing](https://platform.claude.com/spending/billing)에서 지급 내역을 확인할 수 있다.

## 잔액 관측값과 10% 예비분

각 사의 공개 Usage/Costs API는 사용 또는 비용 집계이고, 개인 구독으로 받은 **특정 무료 크레딧의 현재 잔액**은 일반 키로 조회할 수 없다. 따라서 임의의 구독 요금(`$100`)을 잔액으로 표시하지 않는다. 잔액 미입력·기한 만료·입력 8일 경과(주 1회 콘솔 갱신 기준)·잘못된 저널에는 **잔액 확인 안 됨**과 그 이유를 표시한다.

운영자가 해당 API 조직의 혜택 잔액과 만료를 **직접 확인**한 경우, 사이드바의 OpenAI·Claude 링을 눌러 총 크레딧·남은 잔액·만료 시각·앱 전용 사용 여부를 입력한다. 앱이 지금 시각을 `observedAt`으로 붙여 앱 로컬 프로필(Electron `userData` 또는 `REELS_USER_DATA`) 안의 소유자 전용 `meeting-credit-observations.json`(`0600`)에 그 제공자 항목만 바꿔 저장한다. 최근 15분 안에 정산되지 않은 예약이 있어도 저장한다. 그 호출이 콘솔 잔액에 아직 안 잡혔을 수 있으므로 입력 창이 그 건수를 경고로 보여 주고, 몇 분 뒤 다시 입력하면 맞춰진다(2026-12-12, 잔액은 표시용이라 입력을 막지 않는다. 그 전에는 저장을 거절했다). 파일을 직접 고쳐도 되며 형식은 아래와 같다(값은 예시).

```json
{
  "openai": {
    "observedAt": "2026-11-22T12:00:00Z",
    "expiresAt": "2026-12-12T00:00:00Z",
    "totalUsd": 100,
    "remainingUsd": 64.30,
    "exclusiveSpend": false
  },
  "claude": {
    "observedAt": "2026-11-22T12:00:00Z",
    "expiresAt": "2026-12-12T00:00:00Z",
    "totalUsd": 100,
    "remainingUsd": 45.15,
    "exclusiveSpend": false
  }
}
```

- `exclusiveSpend`는 기록용 표시다. **호출 허용 여부와 무관하다**(2026-12-10 사용자 지시 "전용표시랑 사용이랑 관계없게만들어서 그냥 사용을 시켜". 그 전에는 true여야만 호출했고, false면 `shared-spend`로 막았다). 앱 밖에서 같은 크레딧을 쓰면 false로 두어 "로컬 추정 잔액이 실제보다 많을 수 있다"는 것만 남긴다. 10% 예비분도 표시용이며 호출을 막지 않는다. 잘못된 관측, 다른 서비스에서의 차감, 공급자 처리 지연/요금 변경에는 무과금 보장을 할 수 없다. 진행 중이거나 정산되지 않은 작업이 있을 때 관측을 갱신하면 그 사용분이 빠질 수 있다(저장은 하고 경고만 한다).
- 요청 직전 각 모델에 대한 보수적 예상 비용을 앱 전용 저널(`0600`)에 예약한다. 요청이 성공하고 응답에 `usage`(전사 길이 또는 입력·출력 토큰)가 확인되면 같은 예약 ID로 실제 추정 비용을 즉시 정산(`settle`)해 과다 예약 차액을 반영한다. API 오류 등으로 실제 청구 여부를 모르면 예약을 환불해주지 않는다. 작업별로 중복 호출을 자동 재시도하지 않는다.
- 최초 입력값은 **확인한 잔액**, 앱 예약 차감 후에는 **로컬 추정**이라고 표시한다. 이 표시는 조직 전체 비용/실시간 잔액, 정산 영수증이 아니다. 카드 결제, 충전 및 청구 설정을 변경하지 않는다.

## 참고

- [OpenAI 개인 구독 API 혜택](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions), [Claude 개인 구독 API 혜택](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers), [Claude 요금](https://platform.claude.com/docs/en/about-claude/pricing).
- 고정 모델·단가와 요청 본문은 `src/engine/llm/credit-provider.ts` 한 곳에 있다.
