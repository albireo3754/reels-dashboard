# 에이전트 작업 흐름: develop → main(라이브)

이 문서가 Claude·Codex 공통 정본이다(`CLAUDE.md`가 이 문서만 불러온다). 저장소 루트의 `AGENTS.md`는 로컬 전용 비공개 지침이라 추적하지 않는다. 리모트 Codex 세션에는 지시문에 이 문서 경로를 적어 넘긴다. 공개 저장소에서 확인할 수 있는 규칙은 이 문서와 [README](../README.md)다. 세 파일의 역할은 나눠 둔다: 규칙은 여기, 화면·구조·검증 명령의 지도는 README, 기기별 경로는 로컬 `AGENTS.md`이며 서로 복사하지 않는다.

## 로컬 AGENTS.md — 추적하지 않는 기기별 지침

`/AGENTS.md`는 이 Mac에서만 쓰는 파일이라 `.gitignore`에 있고 git 이력에 없다. 공개 감사(`node scripts/audit-public.mjs`)도 `AGENTS.md` 경로를 거부하므로 추적하거나 `git add -f`하지 않는다.

- **두는 것**: 콘텐츠 작업 폴더와 라우팅, 프로필 경로(`REELS_USER_DATA`), 브리지·LaunchAgent 경로, worktree 위치처럼 그 기기에만 맞는 값.
- **두지 않는 것**: 토큰·키·비밀번호·운영 데이터. 그런 값은 Keychain이나 소유자 전용 파일에 둔다.
- **여기에만 두면 안 되는 것**: 다른 에이전트나 리모트 세션이 따라야 하는 규칙. 그런 규칙은 이 문서에 적는다. 로컬 파일에만 있는 규칙은 공개 저장소에 없는 규칙이다.

## 브랜치 두 단계

- **develop**: 기본 브랜치. 모든 개발(로컬·리모트 세션)은 develop에서 브랜치를 따고 develop으로 PR·머지한다. develop 머지는 Mac·사이트에 아무것도 반영하지 않는다.
- **main = 라이브**: main 폴더(`~/side/reels-dashboard`)에서 앱·브리지·autopilot이 실행하는 코드다. `develop → main` PR 머지와 설치는 **로컬 Mac 세션만** 한다. 리모트 세션은 main을 대상으로 PR·머지·push하지 않는다. 같은 GitHub 계정을 쓰므로 기술적으로 막히지 않고 지침으로 지킨다.
- main은 force push·삭제가 막혀 있고 `mobile-briefing` 검사를 요구한다. 관리자는 우회할 수 있으니 우회하지 않는다.

## 폴더 역할 — 2026-11-28 사용자 지시

- **main 폴더 `~/side/reels-dashboard`는 항상 `main`에 둔다.** 실행 앱(`release/mac-arm64/Reels Dashboard.app`), 브리지·autopilot LaunchAgent(`scripts/mobile-briefing/bridge.mjs`, `dist-cli/reels.mjs`), vault `.mcp.json`이 모두 이 폴더를 가리킨다. 이 폴더에서 브랜치를 바꾸거나 개발 커밋을 만들지 않는다.
- **개발·임시 빌드는 worktree에서 한다.** `git worktree add ~/side/worktrees/reels-dashboard-<작업> -b <브랜치> origin/develop`로 따서 작업하고 develop으로 PR한다. 확인용 앱 빌드도 그 worktree에서 한다.
- **라이브 빌드는 main 폴더에서 로컬로 패키징한다.** 클라우드 릴리스(`release:cloud` → `release:install`)는 사용자가 명시적으로 지시했을 때만 쓴다(2026-12-17 사용자 지시. 12-15에 macOS 러너를 못 잡아 세 번 연속 실패했다). 두 절차는 [릴리스](release.md).
- **LaunchAgent 경로를 옮기지 않는다.** `~/side/reels-live`·`releases/<sha>`·`current` 심링크 구조는 쓰지 않는다(이를 만들던 `scripts/live-install.mjs`는 2026-11-28 삭제)(2026-11-28 사용자: "런치에이전트를 왜 옮기는데 … 항상 메인빌드 해서 쓰는거 기준으로만"). plist 경로 전환을 제안·실행하지 않는다.

## 지금 저장소의 모양 — 2026-12-11

- **스택**: Electron 45 + React 19.3 + TypeScript 5.9, Vite 8, ESM, Node 22.16+. 앱 패키지는 `reels-dashboard`, CLI bin은 `reels`(`dist-cli/reels.mjs`)다. 패키징 대상은 Apple Silicon·macOS 15+이고, 소스 빌드에는 Swift 6과 에디터 빌드 의존성이 필요하다.
- **레이어**: `src`는 역할로 먼저, 그 안에서 도메인으로 나눈다. 백엔드 `backend/<도메인>`, 엔진 `engine/<엔진>`, 프론트 `frontend`, 미들웨어 `middleware`, 에이전트가 쓰는 도구 `agent`가 다섯 축이고, 다섯 축이 함께 보는 계약 `domain/<도메인>`, Electron 조립 `desktop`, 업무를 모르는 바닥 `shared/{lib,node}`가 받친다. 의존 방향은 `shared` ← `domain` ← `engine` ← `backend` ← `middleware` ← `agent` ← `desktop`이고, `frontend`는 `shared/lib`·`domain`·`middleware/ipc`만 쓴다. `npm run check:architecture`가 역참조, 도메인 순환, 목록에 없는 외부 패키지, `index.ts`가 있는 폴더의 내부 import, `packages/briefing`의 React·Zod 외 의존, 모바일 사이트의 데스크톱 역참조를 막는다. 허용표와 도메인 목록은 [구조 문서](architecture.md#layers)에 있다.
- **실행 코드**: 앱은 `src/desktop/main.ts`·`preload.ts`(서비스 생성은 `services.ts`, 실행 위치별 경로는 `runtime-paths.ts`, 채널 이름은 `src/middleware/ipc/channels.ts`, 채널 응답은 `ipc/<도메인>.ts`, 보낸 쪽 검사는 `ipc/register.ts`), 화면은 `src/frontend/main.tsx`, CLI는 `src/agent/cli/main.ts`(앱 없이 되는 명령은 `cli/offline`), MCP는 `src/agent/mcp`, 워크플로 명령과 단독 서버는 `src/agent/workflow/main.ts`, 입력폼 명령은 `src/agent/workflow/forms-cli.ts`, 블로그 편집 호스트는 `src/middleware/blog-http/main.ts`에서 시작한다. 도구 정의는 `src/agent/tools` 하나다.
- **저장**: `node:sqlite`의 `reels.sqlite` 하나에 카드·채널별 output·워크플로 run·입력폼·블로그 레퍼런스를 둔다. 파일이 있으면 `dashboard.json`은 다시 읽지도 쓰지도 않으며, 전환은 `reels store migrate --apply`만 한다. 개인 DB와 `-wal`/`-shm`은 0600이다([통합 저장소](unified-store.md)).
- **네이티브**: `native/photosindex`(Swift 6 PhotoKit 보조), `native/editor-engine`(편집 엔진 런타임: Swift 하드웨어 인코딩·슬로우 모션 도구와 FFmpeg. 렌더러는 TypeScript `src/engine/render`), `native/editsax`(Swift 6 AX 보조).
- **파이프라인**: `pipelines/call-shorts`(Node/TS 배치), `pipelines/blog-outreach-bun`(Bun + `bun:sqlite`). 둘은 `src/`와 독립적으로 실행되고 자체 테스트를 가진다.
- **사이트·공용 패키지**: `apps/mobile-briefing`(Next.js on Cloudflare Workers + D1)과 `packages/briefing`(같은 생산 현황 뷰·데이터 계약), `packages/instagram-insights`, `packages/icloud-object-sdk`.
- **문서·스키마**: `docs/`가 계약과 설계 기록의 정본, `schemas/`가 JSON Schema, `workflows/`가 YAML 예, `skills/`가 에이전트 스킬이다. `TASKS.md`는 남은 일과 과거 결정 기록이다.
- **스크립트**: `scripts/build-desktop.mjs`·`build-cli.mjs`가 앱과 `dist-cli` 번들을, `build-native.mjs`·`build-editor.mjs`·`build-edits-native.mjs`가 네이티브 3종을 빌드한다. `audit-public.mjs`(공개 감사)·`verify-spec.mjs`(이관 테스트 바이트 보존)·`check-architecture.mjs`(레이어 경계)가 검증을 맡고, `scripts/mobile-briefing/`이 브리지·사이트 내보내기·지시 실행기를 가진다.
- `main`은 `develop → main` 릴리스 머지 커밋만 앞서고, 릴리스 PR 전에는 develop이 그만큼 앞선다. 두 브랜치의 트리 차이는 그 사이 릴리스 PR뿐이고, 폴더 역할은 그대로다: main 폴더는 main, 개발은 develop worktree.

### 어디에 두나 — 2026-12-26

새 파일은 위에서부터 처음 맞는 줄에 둔다. 검사기의 오류 문구도 이 목록을 가리킨다.

1. Electron API를 쓰거나 서비스를 조립한다 → `src/desktop`
2. React나 DOM으로 화면을 그린다 → `src/frontend` (여러 기능을 조립하면 `screens`, 앱 전체면 `shell`, 업무를 모르면 `ui`, 그 밖은 `features`)
3. 에이전트가 부르는 도구의 정의·처리이거나 MCP·CLI 형식이다 → `src/agent`
4. 들어오는 요청의 전송·신뢰·잠금이나 관측이다 → `src/middleware`
5. 입출력 없는 계약이나 업무 규칙이다 → `src/domain/<도메인>`
6. 업무를 모른다 → 무거운 실행기면 `src/engine`, 작은 유틸이면 `src/shared` (Node를 쓰면 `node`, 아니면 `lib`)
7. 나머지 → `src/backend/<도메인>`

규칙 데이터는 `scripts/architecture-rules.mjs`에 있다. 새 도메인 이름이나 외부 패키지는 여기에 한 줄을 더하고, 남은 예외는 이유와 함께 `scripts/architecture-baseline.json`에 적는다. 이동 전에 딴 브랜치는 [구조 문서의 절차](architecture.md#rebasing-a-branch-made-before-the-move)로 옮긴다.

## 에이전트가 쓰는 표면

- **MCP(앱이 켜져 있을 때만)**: `http://127.0.0.1:4319/mcp`에 `reels_*` 도구, 같은 포트의 `/workflow/mcp`에 `reels_workflow_*`·`reels_form_*` 도구. 포트는 `REELS_MCP_PORT`, 실제 주소는 프로필의 `agent/mcp.json`에도 쓰인다. 앱을 닫으면 엔드포인트도 닫힌다([MCP](mcp-usage.md)).
- **`reels` CLI**: MCP와 같은 도구 정의·같은 소켓을 쓰는 얇은 클라이언트다. 모든 MCP 도구가 `reels <tool-slug>`로 있고, `reels tools --group <id>`의 그룹은 <!-- cli:groups -->`editor`, `render`, `content`, `photos`, `delivery`, `forms`, `analysis`, `blog`, `planning`, `edits`, `insights`, `transcription`, `scheduler`<!-- /cli -->다. 출력은 stdout JSON 한 줄, 쓰기 결과가 불확실하면 재시도하지 말고 상태를 먼저 읽는다([CLI](cli-usage.md)). 명령이나 플래그, 오류를 더하거나 고칠 때는 [CLI 규칙](cli-rules.md)을 따르고, `npm run cli:surface`와 `npm run cli:docs`로 표면 기록과 문서의 목록을 다시 만든다.
- **앱 없이 되는 명령**: <!-- cli:offline -->`prepare-media`, `work-copy`, `collect-instagram-insights`, `autopilot`, `blog-outreach`, `briefing-draft`, `report`, `store`, `warehouse`<!-- /cli -->. `briefing-draft`는 카드의 웹 초안을 브리핑 사이트에 올리며 카드 연결만 앱이 필요하다. 연결 문제는 `reels status`·`reels doctor`로 본다.
- **에이전트 안내**: `reels help agent`가 공통 안내와 주제 목록이고, `reels help agent <topic>`이 직무별 안내다. 주제는 <!-- cli:topics -->`analysis`, `autopilot`, `blog`, `blog-outreach`, `content`, `delivery`, `editing`, `edits`, `forms`, `insights`, `photos`, `scheduler`, `store`, `transcription`, `warehouse`, `workflow`<!-- /cli -->. 역할마다 읽을 주제는 [에이전트 역할](agent-roles.md)에 있다.
- **워크플로**: YAML DSL(`workflows/`, [workflow-dsl](workflow-dsl.md))과 LangGraph 편집 워크플로([workflows](workflows.md), `npm run start:server`), 공통 입력폼(`npm run forms`, [shared-input-forms](shared-input-forms.md)). 셸에서는 `reels workflow <동작>`이 앱이 띄운 워크플로 서버에 요청하고(`list`, `context <runId>`, `create`, `submit` 등 `reels_workflow_*`와 같은 동작), 서버가 없으면 아무것도 보내지 않고 exit 3으로 끝난다. 저장소의 `npm run --silent workflow -- <동작>`은 `reels`가 없거나 낡았을 때 쓴다. 대시보드 실행과 Codex 세션이 같은 폼·답변·결과를 쓴다.
- **경계**: revision(`--expected-updated-at`·`--expected-revision`)과 `*_BUSY`가 두 에이전트의 덮어쓰기를 막는다. 게시·업로드·전송·`run-schedule-now` 같은 바깥 행동은 그 항목에 대한 사용자의 명시적 요청이 있을 때만 한다.

## 최근 기능 지도 — 2026-12-11

에이전트가 "지금 무엇이 있나"를 확인할 때 먼저 보는 목록이다. 각 항목의 계약은 괄호 안 문서가 정본이다.

- **통합 저장소**: 카드·output·run·폼·레퍼런스가 `reels.sqlite` 하나에 있고 `reels store migrate|status|link-run`으로 다룬다([unified-store](unified-store.md)).
- **로컬 분석 창고**: `reels warehouse sync|status|schema|query|search|ingest-ref|log-decision|log-failure|lookup-failure`가 생산 메타데이터·lake 관측·참조·Claude/Codex 사용량을 비공개 SQLite로 모은다. 원본 DB는 읽기 전용이고 앱이 필요 없다([warehouse](warehouse.md)).
- **계획·자동화**: 주간 목표와 게시 대기열([weekly-goals](weekly-goals.md)), 소재 선정 후보([topic-selection](topic-selection.md)), 내장 스케줄러([scheduler](scheduler.md)), 매일 Photos를 앱 저장소로 복사하고 리포트를 남기는 자동 동기화([photos-sync](photos-sync.md)), 퇴근 후 autopilot([autopilot](autopilot.md)).
- **모바일 브리핑**: 사이트 스냅샷·미디어 미리보기·저화질 영상, 그리고 휴대폰에서 보낸 자유 문장 지시를 Paseo 에이전트가 실행하는 지시 큐(`scripts/mobile-briefing/instructions.ts`, `scripts/mobile-briefing/instruction-runner/`). 2026-12-09부터는 Mac이 `tailscale serve`로 같은 PWA를 직접 띄우고(`npm --prefix apps/mobile-briefing run tailnet`), Sites+D1은 Mac이 꺼져 있을 때의 마지막 동기화본으로 남는다. 스노우볼 전략 판본과 원띵 애드포스트 규칙 화면도 이 사이트에 있다([mobile-briefing](mobile-briefing.md)).
- **블로그**: 정본 마크다운(blog-markup v1)과 앱 내 편집 창, 비공개 주석, 스티커, 음성 입력, 발행 요청·예약 공개 확인·웹훅, 댓글 기록([blog-workspace](blog-workspace.md), [markup-editor-integration](markup-editor-integration.md), [blog-voice-intake](blog-voice-intake.md)).
- **이웃 소통**: `reels blog-outreach`는 Bun 실행기가 정본이다. 카톡 수집은 구간 시작 `log_id`부터 읽고, 7일 블랙리스트·게이트·공감 판정·주간 이웃 동기화를 지킨다([blog-outreach](../pipelines/blog-outreach-bun/README.md)).
- **미디어**: GPU 슬로우 모션([slowmo](slowmo.md)), 무음 GIF([gif-convert](gif-convert.md)), 촬영 지도([route-map](route-map.md)), 메타데이터 분석([media-analysis](media-analysis.md)), 카드뉴스([card-news](card-news.md)).
- **지표·비용**: Instagram 인사이트([instagram-insights](instagram-insights.md)), YouTube 영상 지표([youtube-metrics](youtube-metrics.md)), 앱 공통 API 크레딧([api-credit](api-credit.md)), AI 실행 관측(OpenTelemetry)([ai-observability](ai-observability.md)).
- **쇼츠 파이프라인**: 통화 녹음 → 전사·화자분리 → 기획·대본 → 손그림 컷 → 렌더·메타데이터. 자동 업로드하지 않는다([call-shorts](../pipelines/call-shorts/README.md)).

## 환경 변수를 새로 만들지 않는다 — 2026-12-22 사용자 지시

동작을 켜고 끄는 스위치를 환경 변수로 만들지 않는다. 인자·저장된 설정·코드로 정한다. `npm run check:architecture`가 `scripts/check-env.mjs`로 코드가 읽는 환경 변수 이름을 `scripts/env-baseline.json`과 대조해, 목록에 없는 이름이 생기면 실패한다. 기존 이름은 마지막 사용처를 지울 때 목록에서도 뺀다. 목록에 이름을 더하는 것은 사용자가 그 변수를 직접 요청했을 때만 한다.

## 검증

변경 범위에 맞는 것부터 돌린다. 전체 목록과 CI 구성은 [README](../README.md#verification)에 있다.

```sh
npm run check:architecture   # 레이어·도메인·패키지 경계
npm run typecheck            # tsc --noEmit + pipelines/blog-outreach-bun
npm test                     # unit (tests/unit/*.test.ts, 빌드 없이 돈다)
npm run test:runtime         # 빌드한 편집 런타임을 띄우는 테스트 (build:editor 뒤)
npm run test:web             # 공통 웹 렌더러 (Playwright)
npm run test:electron        # 실제 preload/main
npm run test:workflow-ui     # 입력폼 페이지
npm run test:editor-engine   # test:runtime 중 편집 엔진 파일만
npm run test:native          # Swift 보조
npm run test:call-shorts     # 쇼츠 파이프라인 (ffmpeg)
npm run test:blog-outreach   # Bun 이웃 소통 (Bun이 PATH에 있어야 한다)
node scripts/audit-public.mjs --worktree
```

- **앱 검증은 로컬 Mac에서 한다**(2026-12-26 사용자 지시). macOS 러너를 배정받지 못해 릴리스 PR이 반복해서 막혀 클라우드 `verify` 잡을 없앴다. 머지 전에 위 명령 중 변경에 해당하는 것을 로컬에서 돌리고 결과를 PR 본문에 적는다. 공개 감사는 `.githooks`의 pre-commit·pre-push가 돌리고, pre-push는 이어서 유닛 스위트(`npm test`)를 돌려 실패하면 push를 막는다(`git config core.hooksPath`로 연결됐는지 확인. worktree에 `node_modules`가 없으면 `npm ci`부터).
- **CI**: `mobile-briefing`(`.github/workflows/mobile-briefing.yml`, Linux)은 `check:architecture`와 사이트 빌드·built/card-draft/preview 검사를 PR에서만 돌린다. `call-shorts`는 그 파이프라인만 PR과 main push에서 검사한다. `unit`(`.github/workflows/unit.yml`, Linux)은 모든 PR에서 `typecheck`와 `npm test`를 `package.json`이 약속한 최저 Node 22.16.0으로 돌린다(2027-01-02 사용자 지시. 12월에 깨진 유닛 테스트가 머지 뒤에야 두 번 몰아서 발견됐다). 최저 버전은 이 잡을 세우며 22.12에서 22.16으로 올렸다: 22.12는 `node:sqlite`를 플래그 없이 못 부르고, 22.13~22.15는 저장소·창고 테스트가 실패한다.
- **유닛 테스트는 빌드와 Mac 없이 돈다.** 기대는 바깥 도구는 합성 미디어를 만드는 PATH의 `ffmpeg` 하나다. macOS에서만 성립하는 검사는 이유를 적어 그 플랫폼에서만 돌린다. 빌드한 편집 런타임을 띄우는 테스트는 `tests/runtime`에 두고 `npm run test:runtime`으로 돌린다(런타임이 없으면 한 줄로 멈춘다). `tests/unit`에 그런 테스트를 넣으면 `unit` 잡이 실패한다. 이 Mac의 PATH·홈 폴더·고정 지연(`setTimeout` 뒤 단정)에 기대지 말고 위치와 시점을 주입한다. 로컬 Node는 `.nvmrc`(22)를 쓴다.
- **Mac 전용 검증**(Photos·Keychain·LaunchAgent·서명·실제 앱·브리지)은 리모트/Linux에서 하지 않고 PR 본문에 "Mac 검증 필요"로 남긴다. 합성 데이터와 fixture 성공을 실제 Photos 접근의 증거로 쓰지 않는다.
- **버그 수정은 재현부터.** 고치기 전 코드에서 실패하는 회귀 테스트(또는 재현 명령)를 먼저 세운다. 재현이 이미 통과하면 코드를 바꾸지 않고 "이미 해결됨"으로 보고한다. 테스트와 코드를 같은 에이전트가 함께 쓰면 초록불은 둘이 서로 맞다는 말일 뿐이므로, 새 테스트가 고치기 전 커밋에서 실제로 실패하는지 확인한다.
- **고친 버그는 검사로 되돌려 놓는다.** 같은 부류가 다시 들어오지 않도록 회귀 테스트나 결정적 검사(`scripts/check-architecture.mjs`, `scripts/check-env.mjs`, `scripts/audit-public.mjs`, `.githooks`)의 규칙 한 줄로 박아 둔다. 이 문서의 주의 문장은 매번 읽히지 않지만 검사는 매번 돈다.
- 토큰·Keychain 값·개인 경로·운영 데이터는 지시·커밋·PR에 넣지 않는다. 커밋 전 `node scripts/audit-public.mjs --worktree`, PR 전 이력까지 본다.

## 리모트 세션에 넘길 때

- 지시문에 "`docs/agent-workflow.md`를 먼저 읽고, develop 기반 브랜치에서 작업해 develop으로 PR"을 적는다.
- **지시문은 결과·지킬 선·완료 기준으로 적는다.** 단계를 1·2·3으로 잘게 지정하면 모델이 더 나은 순서를 못 찾는다. 무엇을 끝내면 되는지, 건드리면 안 되는 것, 끝났다고 볼 기준(테스트·검증 명령)을 적고 순서는 맡긴다.
- Mac 전용 검증(Photos, Keychain, LaunchAgent, 서명, 실제 앱·브리지)은 리모트에서 하지 않고 PR 본문에 "Mac 검증 필요"로 남긴다.
- 토큰·Keychain 값·개인 경로·운영 데이터는 지시·커밋·PR에 넣지 않는다. 커밋 전 `npm run audit:public`.
