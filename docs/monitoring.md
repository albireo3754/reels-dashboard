# 모니터링 — 지표 한눈에 보기

대시보드는 지금 할 일과 에이전트·루틴을 관리하는 화면이고, 모니터링은 숫자의 추이만 보는 화면이다(2026-12-27 사용자 지시: "모니터링과 대시보드를 구분"). 왼쪽 메뉴의 **모니터링**에서 연다.

## 화면

- 지표별 패널을 화면 너비에 맞춰 나란히 배치한다. 처음에는 모두 펼쳐져 있고, 제목을 누르면 해당 패널만 접거나 펼칠 수 있다. 아래로 스크롤하면 나머지 패널이 보인다.
- 모든 패널에 같은 기간(14·30·90일)을 적용한다. 합계, 일 평균, 최근 값, 수집된 날 수를 그래프 위에 둔다.
- 선이 끊긴 날은 수집되지 않은 날이다. 0으로 채우지 않는다.
- 마우스를 올리거나 그래프에 초점을 두고 좌우 화살표를 누르면 그날 값이 보인다. "표로 보기"에 같은 값이 있다.

## 데이터

화면은 `monitoring:read` 채널로 `src/backend/insights/monitoring.ts`의 `readMonitoring`을 부른다. 이 함수는 프로필의 `warehouse.sqlite`([분석 창고](warehouse.md))를 읽기 전용으로 열 뿐, 수집하거나 다시 만들지 않는다. 창고는 `reels warehouse sync`가 갱신한다. 창고가 없거나 스키마가 다르면 오류 대신 안내 문구를 돌려준다. 데모와 background QA 실행은 실제 파일을 열지 않고 "예시 데이터"를 쓴다.

| 지표 | 창고의 출처 | 계산 |
| --- | --- | --- |
| 블로그 글 조회수 | `fact_content_metrics` (`naver_blog`, `views`, `day`) | 글별 그날 값의 합 |
| 릴스 조회 증가 | `fact_content_metrics` (`instagram`, `views`, `lifetime`) | 릴스별 누적 값이 전날보다 늘어난 양의 합 |
| Instagram 프로필 조회·순 팔로우 | `fact_account_daily` | 수집이 끝난 날(`is_partial_day=0`)의 값 |
| YouTube 영상 조회 증가 | `fact_content_metrics` (`youtube`, `public_view_count`, `lifetime`) | 영상별 누적 값이 전날보다 늘어난 양의 합 |
| AI 토큰 사용량 | `fact_ai_sessions` | `usage_date_kst`별 `total_tokens` 합 |

누적 값에서 증가분을 낼 때, 처음 관측된 항목은 게시 당일이나 다음 날에 관측된 경우에만 첫 값을 그날 증가로 센다. 오래된 항목이 처음 수집된 날에 전체 누적이 하루에 몰리는 것을 막기 위해서다. 같은 이유로 전날 수집이 없던 날은 비워 둔다. 그날의 차이는 여러 날치 증가라서 하루 값이 아니다(`dailyGains`, `src/domain/insights/monitoring.ts`).

## 없는 것

블로그 방문자 수와 애드포스트 수익은 창고에 아직 없어서 그래프에도 없다. 창고에 들어오면 `read`의 목록에 한 줄을 더한다.
