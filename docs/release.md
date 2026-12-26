# 릴리스: 로컬 빌드가 기본, 클라우드는 지시받았을 때만

**라이브 앱은 Mac의 main 폴더에서 로컬로 패키징해 바꾼다.** 클라우드 릴리스(GitHub Actions의 macOS 러너에서 패키징)는 사용자가 「클라우드 릴리스로」라고 명시했을 때만 쓴다. 지시가 없으면 `release:cloud`를 돌리지도, 대안으로 제안하지도 않는다(2026-12-17 사용자 지시).

이유: 2026-12-15 밤 main `21b0ae7` 릴리스에서 Release 워크플로가 세 번 연속 한 단계도 시작하지 못하고 끝났다. GitHub가 남긴 사유는 「The job was not acquired by Runner of type hosted even after multiple attempts」(macOS arm64 러너 용량 부족)였다. 워크플로 설정으로 고칠 수 없고 한 번에 18~37분을 기다리다 실패했다. 그 릴리스는 로컬 빌드로 나갔다.

## 로컬 빌드 흐름 (기본)

1. `develop → main` 릴리스 PR을 머지한다([에이전트 작업 흐름](agent-workflow.md), 로컬 Mac 세션만).
2. main 폴더(`~/side/reels-dashboard`)에서 `git pull --ff-only` → `npm ci`. `src` 파일이 옮겨진 릴리스(2026-12-26 레이어 이동이 첫 사례)는 이때 저장소 밖 스크립트의 import도 같이 고친다. 콘텐츠 작업 폴더에서 `reels-dashboard/src/`를 찾아 지금도 실행하거나 복사해 쓰는 파일만 고치고, 새 위치는 `scripts/architecture-moves.json`에서 확인한다. pull 전에 고치면 아직 옛 구조인 main 폴더에서 깨진다.
3. monitor에 실리는 값이 바뀐 릴리스는 모바일 사이트를 먼저 배포한다. `list-projects`의 기본값이 요약으로 바뀌는 첫 릴리스는 5번 전에 모바일 브리지를 다시 띄우고 확인한다. 순서는 [모바일 브리핑](mobile-briefing.md#로컬-서비스)에 있다. 앱만 바꾸면 휴대폰 사이트 동기화가 멈춘다.
4. `npm run package:mac -- --config.directories.output=release/pending/local-<커밋 7자>`로 실행본과 다른 폴더에 패키징한다. 패키징된 앱에서 `Contents/Resources/editor-runtime/reels-editor --help`와 네이티브 보조 서명(`codesign --verify --strict`)을 확인한다.
5. 앱을 정상 종료하고, 이전 실행본을 `release/backups/mac-arm64-before-local-<커밋 7자>-<날짜>`로 옮기고, 새 앱을 `release/mac-arm64`에 놓는다.
6. `/usr/bin/open -n --env REELS_DEV_MODE=1 "release/mac-arm64/Reels Dashboard.app"`으로 띄우고 `reels status`가 online인지 확인한다.
7. `npm run release:archive -- release/backups/<폴더> <이전 실행본의 커밋>`으로 이전 실행본을 초안 릴리스(`local-<날짜>-<커밋 7자>`)에 올린다. 올린 파일의 체크섬이 맞으면 로컬 사본을 지운다. 커밋은 GitHub에 있는 것이어야 하므로, 로컬에만 있는 정렬 커밋이면 파일이 같은 origin 커밋을 준다. 올릴 수 없으면 로컬 사본을 그냥 지운다. Mac에 이전 실행본을 쌓아 두지 않는다(2026-12-26 사용자 지시).

앱을 끄는 5번은 실행 중인 작업(블로그 run의 분석·렌더, 예약 실행)이 없는 때에 한다.

## 클라우드 흐름 (사용자가 명시했을 때만)

앱 패키징(`package:mac`)을 GitHub Actions의 macOS 러너에서 돌리고 Mac은 만들어진 zip을 받아 바꿔 끼운다. 2026-12-12에 추가했다. 러너가 배정되지 않아 작업이 시작하지 못하면 다시 돌리지 말고 로컬 빌드 흐름으로 넘어간다.

1. `develop → main` 릴리스 PR을 머지한다([에이전트 작업 흐름](agent-workflow.md)의 규칙 그대로, 로컬 Mac 세션만).
2. Release 워크플로(`.github/workflows/release.yml`)를 `main`에서 실행한다. 방법은 셋 중 하나다.
   - 터미널: `npm run release:cloud`(공개까지 하려면 `npm run release:cloud -- --publish`). 끝날 때까지 기다렸다가 태그를 출력한다.
   - GitHub: Actions → Release → Run workflow(브랜치 `main`).
   - API: `POST /repos/albireo3754/reels-dashboard/actions/workflows/release.yml/dispatches`, 본문 `{"ref":"main","inputs":{"publish":"false"}}`.
3. 워크플로가 `npm ci` → `package:mac` → 패키징된 앱 점검(편집 엔진 실행, 네이티브 보조 서명 검증) → zip과 sha256을 GitHub Release에 올린다. 태그는 `build-<UTC 날짜-시각>-<커밋 7자>`다.
4. Mac의 main 폴더(`~/side/reels-dashboard`)에서 `npm run release:install -- <태그>`로 받아 `release/pending/<태그>`에 풀고 검사한다. 이어서 `npm run release:install -- <태그> --swap`이 앱을 끄고, 이전 실행본을 `release/backups/mac-arm64-before-<태그>`로 옮기고, 새 앱을 `release/mac-arm64`에 놓고 다시 켠다. 태그를 생략하면 가장 최근 `build-*` 릴리스를 쓴다(`local-*`은 보관한 이전 실행본이라 건너뛴다). 이전 실행본은 로컬 흐름 7번대로 올리고 지운다.

monitor에 실리는 값이 바뀐 릴리스는 지금처럼 모바일 사이트를 먼저 배포한다. 로컬 흐름 3번의 브리지 재시작은 `--swap` 전에 한다. 이 순서는 워크플로가 대신해 주지 않는다.

## 초안과 공개

기본은 **초안(draft) 릴리스**다. 저장소가 공개이고 앱 번들에 GPL 구성의 FFmpeg가 들어 있어서, 공개 릴리스는 바이너리 배포가 된다([편집 엔진](editor-engine.md#build)의 라이선스 문단). 초안은 저장소 멤버만 받을 수 있고 `gh release download`로 받는 데 문제가 없다. 공개가 필요할 때만 `--publish`를 쓴다.

## 서명

앱 본체도 로컬 패키징 때 Developer ID로 서명한다(`scripts/sign-app.mjs`). ad-hoc 서명이면 빌드마다 손쉬운 사용·화면 기록 허용이 무효가 된다([Edits 자동화](edits-automation.md#app-signature-and-permissions)).

네이티브 보조(`editsax`, PhotosIndex.app)는 Developer ID로 서명돼야 한다. Mac의 사진·손쉬운 사용 권한이 서명 주체를 따라가기 때문이다. 인증서 개인 키는 GitHub에 올리지 않는다. 대신 둘로 나눴다.

- **러너**: `PHOTOSINDEX_SIGNING_MODE=ci-adhoc`으로 패키징한다. 릴리스에 올라가는 zip의 보조는 ad-hoc 서명이라 그대로는 권한을 받지 못한다.
- **Mac**: `release:install`이 받은 앱을 풀고 `scripts/release-resign.mjs`로 두 보조를 로컬 키체인의 Developer ID로 다시 서명한다. PhotosIndex.app은 로컬 빌드와 같은 `sign-app.sh`·entitlements를 쓰고, `editsax`는 `build-edits-native.mjs`와 같은 identifier·옵션을 쓴다. 서명 주체가 Developer ID가 아니면 설치를 멈춘다. 서명은 몇 초면 끝나고 컴파일은 하지 않는다.

## 에이전트에게 시킬 때

릴리스를 맡길 수 있는 조건은 그 에이전트가 이 저장소에 `gh`나 GitHub API를 쓸 수 있는 것이다. 지시문은 이렇게 준다.

> reels-dashboard를 클라우드로 릴리스해 줘. 저장소 docs/release.md 「흐름」 2번대로 main에서 Release 워크플로를 실행하고(초안), 끝나면 릴리스 태그와 실행 URL을 알려 줘. 실패하면 실패한 단계 이름과 로그 끝 20줄을 알려 주고 다시 돌리지 마. main 머지와 Mac 설치는 하지 마.

- 슬랙 「로지 릴스」의 Pickle·Muse가 GitHub에 접근할 수 있는지는 2026-12-12에 확인하지 못했다. 접근할 수 없으면 워크플로를 시작할 수 없다.
- `develop → main` 머지와 Mac 설치(4번)는 계속 로컬 Mac 세션의 일이다.

## 검증 기록

- 2026-12-13: main `3358197`에서 Release 워크플로 첫 실행 성공(약 18분, 초안 릴리스 `build-20261212-1830-3358197`). Mac에서 `npm run release:install -- build-20261212-1830-3358197`이 내려받기·체크섬·압축 해제·재서명·편집 엔진 실행 확인까지 약 20초에 끝났다. 재서명 뒤 PhotosIndex.app과 `editsax`는 Developer ID·hardened runtime·로컬 빌드와 같은 identifier였고, 스테이징된 앱의 편집 엔진으로 `tests/unit/editor-engine.test.ts` 16개가 통과했다.

## 남은 일

- [ ] 클라우드에서 만든 앱에서 사진·손쉬운 사용 권한이 유지되는지 실사용 확인(`--swap` 자체는 2026-12-13에 성공).
- [ ] main 폴더(`~/side/reels-dashboard`)가 origin/main과 갈라져 있으면 먼저 맞춘다. `release:install`은 그 폴더의 스크립트와 entitlements로 재서명한다.
- [ ] Pickle·Muse의 GitHub 접근 확인.
