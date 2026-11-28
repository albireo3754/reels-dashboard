## 무엇

이슈 #5의 첫 범위인 **표지 별도 원본 + 표지 배경 밝기·대비·채도 보정**을 구현했습니다. 영상 `sourcePath`는 그대로 두고, 표지 배경만 다른 영상(MOV/MP4)이나 사진(PNG/JPG/WebP)에서 고를 수 있습니다.

### 완료 기준 대응

| 기준 | 구현 |
| --- | --- |
| 영상 source를 바꾸지 않고 표지용 영상/이미지 선택 | `EditorProject.coverSource` + 레코드의 경로·크기·mtime, `EditorService.setCoverSource`/`chooseCoverSource`, 표지 섹션의 **표지용 영상·이미지 선택 / 표지에 이 원본 사용 / 표지 원본 해제** |
| 표지 시점·크롭과 밝기·대비·채도 저장·초기화 | `cover.sourceMode`·`cover.crop`·`cover.adjust`, **배경 보정 초기화 / 크롭 초기화 / 표지 원본 해제**, `resetCoverAdjust`·`resetCoverCrop`, MCP 패치의 `null` 삭제 |
| 배경 보정과 오버레이 분리 | `cover_background.py`가 배경 프레임만 크롭·보정한 뒤 vendored 썸네일/팔로우 렌더러가 그 위에 훅·핀·서명을 그림 |
| 같은 엔진으로 보정 전후 미리보기·최종 PNG | 미리보기·내보내기 모두 `reels-editor cover`. **보정 전후 미리보기**는 같은 요청에 `coverBaseline: true`만 더해 보정값을 뺀 배경을 만듦 |
| 저장·재열기·MCP 부분 수정에서 유지 | 레코드 저장/재열기 왕복, `reels_update_project` 패치의 `cover.sourceMode/crop/adjust`, 새 `reels_set_cover_source` |
| 원본 보존과 적용 값·출력 기록 | 두 원본 모두 읽기 전용(출력이 덮어쓰면 거부), `.style.json`의 `cover_source`(경로·종류·시각·별도 여부)·`cover_crop`·`cover_adjust`(퍼센트·배율·순서)·`adjust_applied`·`output_size` |

### 바뀐 곳

- **엔진**: `native/editor-engine/cover_background.py`(신규) — 별도 원본 선택, 시점, 프레임 비율 크롭(최소 변 0.1, 프레임 밖 거부), `ImageEnhance` 기반 밝기→대비→채도(퍼센트→배율). `editor_cli.py`는 준비된 배경 PNG를 vendored `thumbnail` 렌더러에 넘기고 매니페스트의 출처를 실제 원본으로 되돌려 적용 값을 덧붙입니다. `follow_cover.py`도 같은 `background()`를 씁니다. `probe`가 사진의 크기(`duration: null`)를 읽습니다. `output_path`는 영상 원본과 표지 원본 모두 덮어쓰기를 거부합니다.
- **모델/서비스**: `cover.sourceMode`("video" 기본), `cover.crop`, `cover.adjust`(±50 %, 채도 −100…100 %), 레코드 `coverSource`. `trusted()`가 표지 원본의 크기·mtime을 대조하고, 바뀌면 저장·미리보기를 멈추되 **해제는 막지 않습니다**(삭제된 원본에 갇히지 않게). `reels-media://video/{id}/cover`로 원본 재생·사진 표시.
- **UI**: 표지 섹션의 원본 선택/해제, 원본 재생에서 **이 시점을 표지로**, 크롭·보정 입력과 초기화, **보정 전후 미리보기**(같은 엔진 두 번).
- **MCP/CLI**: `reels_set_cover_source {sourcePath | remove:true}`, 패치 스키마 확장, CLI 그룹·예시.

### 하위 호환

`cover.sourceMode`·`crop`·`adjust`가 없는 기존 프로젝트는 새 키 없이 그대로 열리고 원본 색·전체 프레임으로 렌더됩니다. `import_video`의 설정 재사용은 새 영상에 표지 원본이 없으므로 `sourceMode`를 `video`로 되돌립니다. 영상 전체 색보정·LUT·자동 보정은 넣지 않았습니다.

## 검증

로컬(Linux, 실행 런타임 대신 시스템 ffmpeg + 폰트 대체):
- `tsc --noEmit` 통과, `npm run check:architecture` 통과, `npm run verify:spec` 통과, `node scripts/audit-public.mjs --worktree` 통과, `npm run build:web` 통과.
- 단위: `tests/unit/editor-cover-source.test.ts`(신규 5개 — 부착·재열기·해제, 요청 JSON의 `coverSourcePath`/`crop`/`adjust`/`coverBaseline`, 원본 변경·미지원 확장자·덮어쓰기 거부, 삭제된 원본 해제, 설정 재사용, 이미지 media 라우트), `tests/unit/editor.test.ts`(+3개 — 한도·초기화·하위 호환, 별도 영상 길이로 시점 제한, MCP 패치 유지/삭제), `reels-cli`(도구 예시 스키마) 등 관련 슈트 통과.
- 엔진: `test_editor.CoverSourceTests`(신규 7개) 통과 — 1초 편집 원본과 다른 1.2초 두 색 원본에서 0.8초 프레임 사용, 사진 크롭(400×600)과 미리보기=최종 PNG 바이트 일치, −40 % 밝기에서 배경만 어두워지고 훅은 255 유지, baseline 미리보기, 팔로우 카드, 잘못된 크롭·범위·없는 파일·원본 덮어쓰기 거부, 사진 probe. 기존 `TimingTests`·`ProxyPlanTests`도 통과.
- 기존 실패는 이 브랜치와 무관한 환경 한계입니다: `develop` 원본 워크트리에서도 같은 15개(ffmpeg/sharp/PTY 바이너리 의존)가 실패합니다.

CI: 아래 `Verify` 결과를 확인합니다.

### Mac 검증 필요

- 실제 앱에서 표지 원본 선택 다이얼로그, 별도 영상 재생(`reels-media://video/{id}/cover`), 사진 표지 표시, 보정 전후 미리보기 2회 호출의 체감 속도.
- 패키징 런타임(`build:editor`)에서 새 `cover_background.py`가 포함되는지(리모트는 macOS 런타임을 빌드하지 않음).
- Electron/web E2E는 이 환경에 브라우저가 없어 실행하지 못했습니다(CI가 수행).

합성 영상·사진만 사용했고 개인 촬영본·작업 문안은 넣지 않았습니다.
