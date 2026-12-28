# 로컬 전사·회의록

Desktop 앱에서 대시보드 상단의 **전사·회의록**을 열면 음성 전사, 전사 원문으로부터의 회의록 작성을 사용할 수 있다. 전사·회의록은 앱 공통 [API 크레딧](api-credit.md)에 연결된 기능(`meeting-notes`) 하나다. 키와 사용 기록(잔액 관측·원장)은 크레딧이 맡고, 키는 앱의 **설정 → API 키**에서 연결한다([키 연결](api-credit.md#키-연결)). 공식 키가 있으면 따로 켤 실행 스위치 없이 호출한다. 잔액 입력과 기능별 사용액은 사이드바 크레딧 링에서 본다. 여기서 입력한 음성·텍스트·결과는 프로젝트, 공유 스냅샷, 실행 로그에 저장하지 않는다. 탭을 떠나기 전에 필요한 결과는 복사한다.

- **전사:** 원본을 고른 뒤 로컬 FFmpeg/FFprobe로 2시간 이내 음성 트랙만 꺼내고 메타데이터·영상·원본 파일명을 제거한다. OpenAI 공식 Audio Transcriptions API의 `gpt-transcribe`에 발음을 해석할 짧은 참고 맥락을 넣고 JSON 전사문만 읽는다. 공개 요금은 분당 $0.0045이지만, 로컬에서는 분당 $0.006으로 올림 예약한다. 이 값은 청구 영수증이 아니다. Claude에 음성을 보내지 않는다. 사용할 수 없으면 다른 방법으로 전사한 텍스트를 붙여넣는다.
- **회의록:** 입력한 맥락과 전사본만 대상으로 OpenAI Responses API → Claude Messages API를 시도한다. 도구 호출·검색 없이 한국어로 정리한다. 두 경로를 사용할 수 없고 사용자에게서 이번 입력의 전송 및 fallback 동의를 받은 경우, 이 앱의 기존 격리 패턴으로 **Codex 로그인 세션**에 텍스트만 전달한다. API 키를 자식 프로세스에 전달하지 않는다. Codex 경로는 기존 구독 세션의 사용 한도/과금 규칙을 따르며, 이 화면에 표시한 API 혜택 크레딧을 쓰는 게 아니다. Claude Code의 구독 로그인으로 자동 우회하지 않는다.
- 원본에 사적인 대화가 포함되면 해당 제공자로 보낼 권한이 있는지 먼저 확인한다. 공급자가 제공하는 저장/데이터 처리 정책은 앱이 변경하지 않는다.

## 참고

- 키 연결, 잔액 관측, 10% 예비분: [api-credit.md](api-credit.md).

- [Audio Transcriptions](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create), [GPT-Transcribe 모델·요금](https://developers.openai.com/api/docs/models/gpt-transcribe).
- [Messages API](https://platform.claude.com/docs/en/api/messages/create), [요금](https://platform.claude.com/docs/en/about-claude/pricing).
- [Codex 인증](https://learn.chatgpt.com/docs/auth), [Claude Code 인증 및 용도 제한](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

이 연결은 SDK와 같은 공식 HTTPS API를 Node 내장 HTTP 클라이언트로 호출한다. SDK 패키지는 이 환경에서 내려받을 수 없었고, 기존 Codex 구독 경로에는 프로젝트의 이미 설치된 CLI를 재사용한다.
