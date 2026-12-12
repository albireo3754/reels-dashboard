# 클라우드 릴리스

앱 패키징(`package:mac`)을 Mac에서 돌리지 않고 GitHub Actions의 macOS 러너에서 돌린다. Mac은 만들어진 zip을 받아 바꿔 끼우기만 한다. 2026-12-12에 추가했고, **아직 실제로 한 번도 끝까지 돌리지 못했다**(아래 「남은 일」의 인증서 secret이 없어서다).

## 흐름

1. `develop → main` 릴리스 PR을 머지한다([에이전트 작업 흐름](agent-workflow.md)의 규칙 그대로, 로컬 Mac 세션만).
2. Release 워크플로(`.github/workflows/release.yml`)를 `main`에서 실행한다. 방법은 셋 중 하나다.
   - 터미널: `npm run release:cloud`(공개까지 하려면 `npm run release:cloud -- --publish`). 끝날 때까지 기다렸다가 태그를 출력한다.
   - GitHub: Actions → Release → Run workflow(브랜치 `main`).
   - API: `POST /repos/albireo3754/reels-dashboard/actions/workflows/release.yml/dispatches`, 본문 `{"ref":"main","inputs":{"publish":"false"}}`.
3. 워크플로가 `npm ci` → `package:mac` → 패키징된 앱 점검(편집 엔진 실행, 네이티브 보조 서명 검증) → zip과 sha256을 GitHub Release에 올린다. 태그는 `build-<UTC 날짜-시각>-<커밋 7자>`다.
4. Mac의 main 폴더(`~/side/reels-dashboard`)에서 `npm run release:install -- <태그>`로 받아 `release/pending/<태그>`에 풀고 검사한다. 이어서 `npm run release:install -- <태그> --swap`이 앱을 끄고, 이전 실행본을 `release/backups/mac-arm64-before-<태그>`로 옮기고, 새 앱을 `release/mac-arm64`에 놓고 다시 켠다. 태그를 생략하면 가장 최근 릴리스를 쓴다.

monitor에 실리는 값이 바뀐 릴리스는 지금처럼 모바일 사이트를 먼저 배포한다. 이 순서는 워크플로가 대신해 주지 않는다.

## 초안과 공개

기본은 **초안(draft) 릴리스**다. 저장소가 공개이고 앱 번들에 GPL 구성의 FFmpeg가 들어 있어서, 공개 릴리스는 바이너리 배포가 된다([편집 엔진](editor-engine.md#build)의 라이선스 문단). 초안은 저장소 멤버만 받을 수 있고 `gh release download`로 받는 데 문제가 없다. 공개가 필요할 때만 `--publish`를 쓴다.

## 서명

네이티브 보조(`editsax`, PhotosIndex)는 Developer ID 서명이 아니면 빌드가 멈춘다. Mac의 사진·손쉬운 사용 권한이 서명 주체를 따라가기 때문이다. 그래서 워크플로는 저장소 secret 두 개가 없으면 첫 단계에서 실패한다.

- `MACOS_CERTIFICATE_P12`: Developer ID Application 인증서와 개인 키를 내보낸 `.p12`의 base64.
- `MACOS_CERTIFICATE_PASSWORD`: 그 `.p12`의 암호.

넣는 법(키체인 접근에서 인증서를 `.p12`로 내보낸 뒤):

```sh
base64 -i DeveloperID.p12 | gh secret set MACOS_CERTIFICATE_P12
gh secret set MACOS_CERTIFICATE_PASSWORD
```

개인 키를 GitHub에 올리는 일이므로 사람이 직접 한다. 에이전트는 인증서를 내보내거나 secret을 넣지 않는다.

## 에이전트에게 시킬 때

릴리스를 맡길 수 있는 조건은 그 에이전트가 이 저장소에 `gh`나 GitHub API를 쓸 수 있는 것이다. 지시문은 이렇게 준다.

> reels-dashboard를 클라우드로 릴리스해 줘. 저장소 docs/release.md 「흐름」 2번대로 main에서 Release 워크플로를 실행하고(초안), 끝나면 릴리스 태그와 실행 URL을 알려 줘. 실패하면 실패한 단계 이름과 로그 끝 20줄을 알려 주고 다시 돌리지 마. main 머지와 Mac 설치는 하지 마.

- 슬랙 「로지 릴스」의 Pickle·Muse가 GitHub에 접근할 수 있는지는 2026-12-12에 확인하지 못했다. 접근할 수 없으면 워크플로를 시작할 수 없다.
- `develop → main` 머지와 Mac 설치(4번)는 계속 로컬 Mac 세션의 일이다.

## 남은 일

- [ ] 저장소 secret 두 개 등록(사람).
- [ ] 첫 실행으로 워크플로와 `release:install`을 끝까지 확인. `--swap`은 실행 중인 앱을 끄고 바꾸므로 첫 번째는 사람이 보는 앞에서 한다.
- [ ] Pickle·Muse의 GitHub 접근 확인.
