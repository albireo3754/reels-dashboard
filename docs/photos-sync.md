# Photos 자동 동기화

하루 한 번 최근 14일의 Photos를 훑어, 아직 안 가져온 사진·영상을 앱 저장소로 복사하고 실행마다 리포트 한 건을 남긴다(2026-12-26 사용자 지시). 카드 연결, 편집 프로젝트 생성, AI 분석은 하지 않는다. Photos 원본은 읽기만 하고, 사본은 이 Mac 밖으로 나가지 않는다.

기본값은 꺼짐이다. 예약을 등록해야 돈다.

```sh
reels set-schedule --input '{"id":"photos-sync","name":"Photos 자동 동기화","action":{"kind":"photos-sync","since":"2026-12-08"}}'
reels run-schedule-now --id photos-sync   # 등록 직후 첫 실행. 새 예약의 첫 tick은 시각만 기억한다
reels get-photos-sync --limit 3
```

기본 시각은 매일 04:20 KST, 놓친 회차 보정은 24시간, 제한 시간은 120분이다. 앱이 며칠 꺼져 있었어도 다시 켜면 한 번만 돈다.

## 무엇을 복사하나

- **조회하는 날**: 오늘을 포함한 최근 14일, 아직 훑지 않은 날(첫 실행은 `since`부터), 실패·남은 항목이 있는 날. 이 날들은 14일이 지나도 다시 본다.
- **건너뛰는 것**: 스크린샷, 촬영 목록에서 「제외」한 자산, 이미 가져온 자산. 가져온 기록은 있는데 사본이 지워진 자산도 다시 복사하지 않는다. 카드로 가져올 때는 복구된다.
- **놓칠 수 있는 것**: 14일보다 전에 찍었는데 나중에 iCloud로 처음 올라온 사진. 리포트의 촬영일 범위로 어디까지 봤는지 알 수 있다.
- 권한이 일부 사진만 허용이면 허용된 것만 복사하고, 전체 허용으로 바뀐 뒤 같은 기간을 다시 본다.
- 제외 목록(`photos-catalog.json`)을 읽지 못하거나 읽지 못해 옮겨 둔 `photos-catalog.unreadable-*.json`이 있으면 복사하지 않는다(`catalog-unreadable`). 내용을 확인하고 그 파일을 다른 곳으로 옮기면 다시 돈다.

## 용량

복사 뒤 디스크 여유가 20GB 아래로 내려가게 되면 쓰기 전에 멈춘다. 네이티브 보조가 중단된 사본을 먼저 치운 뒤 예상 크기와 데이터 조각마다 여유를 확인하고(블록·기록 파일 몫으로 4MiB를 더 남긴다), 확정 직전에 다시 확인한다. 여유를 읽지 못해도 쓰지 않는다. 남은 항목은 다음 회차에 이어진다. 카드로 직접 가져오는 복사에는 이 제한이 없다.

## 중단과 재사용

- 사본은 `native/editor-sources/sync-<자산 ID>/`에 있다. 복사 중에는 `.sync-partial-<자산 ID>`이고 끝나면 한 번에 이름이 바뀐다. 기록하기 전에 앱이 꺼져도 완성된 폴더를 다시 쓴다.
- 가져오기 기록은 묶음 가져오기와 같은 `photos-imports.json`이다. `reels_import_photos_bundle`과 `reels_import_photos_video`는 이 사본을 다시 복사하지 않고 쓴다. 같은 자산을 동시에 요청하면 진행 중인 복사를 함께 쓴다.
- 현재 날짜 색인(`reels_photos_index`)은 바꾸지 않는다. 네이티브 명령 `library.scan`·`library.materialize`는 하루 단위로 읽고 상태를 남기지 않는다. 렌더러와 MCP의 Photos 요청으로는 부를 수 없다.
- 앱을 끌 때 동기화만 돌고 있으면 확인창을 띄우지 않는다. 다음 회차에 이어진다.

## 리포트

`<userData>/photos-sync.json`(0600)에 최근 60건을 둔다. 앱의 Photos 보관함 위쪽과 `reels_get_photos_sync`(`reels get-photos-sync`)가 같은 내용을 보인다.

| 상태 | 뜻 | 예약 실행 기록 |
| --- | --- | --- |
| `copied` | 새로 복사함 | `ok` |
| `nothing-new` | 새 항목 없음 | `ok` |
| `permission-required` | 권한 필요. 조회하지 못했으므로 개수가 없다(0이 아니다) | `blocked` |
| `disk-limit` | 20GB 하한에서 멈춤 | `partial` |
| `partial` | 일부 실패 또는 읽지 못한 날이 있음 | `partial` |
| `interrupted` | 앱 종료·제한 시간·강제 종료. 둘의 구분은 예약 실행 기록에 있다 | `interrupted`·`failed/timeout` |
| `failed` | 실행하지 못함(`reason` 참고) | `failed` |

조회한 촬영일은 끊긴 구간마다 따로 적고(`ranges`), 읽지 못한 날은 `unreadDates`에 둔다. 방문 묶음마다 시각, 영상·사진 수, 새 복사·실패·남은 수, 그때 이미 연결돼 있던 카드를 적는다. 실패 사유는 코드만 남기고 경로나 위치는 적지 않는다. `ok`가 아닌 회차만 알림이 간다. 권한이 없어도 예약은 꺼지지 않는다.

## 이전 버전 앱으로 되돌릴 때

이 동작을 모르는 앱은 `schedules.json` 전체를 읽지 못한다. 앱을 끄고 `<userData>/scheduler/schedules.json`에서 `photos-sync` 항목만 지운 뒤 이전 앱을 켠다. 일시정지만 해서는 안 된다.

## 코드

| 파일 | 내용 |
| --- | --- |
| `src/domain/photos/photos-sync.ts` | 상태·리포트 스키마, 한 줄 요약 |
| `src/backend/editing/reels/model/photos-sync.ts` | 조회할 날, 거르기, 복사 순서, 리포트 |
| `src/backend/editing/reels/api/editor-service.ts` | `copyPhotosAsset`: 기록 잠금과 진행 중 복사 공유 |
| `src/backend/photos/photos-sync.ts` | 저장, 파일 확인, 스케줄러 실행기 |
| `native/photosindex/Sources/PhotosIndexApp/PhotoLibrarySyncService.swift` | 하루 조회, 하한을 지키는 복사 |

테스트는 `tests/unit/photos-sync.test.ts`, `tests/electron/photos-sync.spec.ts`, `PhotoLibrarySyncServiceTests.swift`, `ResourceWriteGuardTests.swift`다. 실제 Photos는 쓰지 않는다.
