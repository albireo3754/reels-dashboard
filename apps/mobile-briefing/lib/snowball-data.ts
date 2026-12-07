// Loaded by the authenticated server page. Keep the client import type-only.
export type StrategySection = {
  title: string;
  columns: string[];
  rows: string[][];
  empty: string;
};

export type SnowballData = {
  edition: string;
  priorities: { next: string | null; moonshot: string | null };
  next: StrategySection[];
  moonshot: StrategySection[];
  method: StrategySection[];
  prompt: string;
  actions: { id: string; track: string; title: string }[];
};

function section(title: string, columns: string[], empty: string): StrategySection {
  return { title, columns, rows: [], empty };
}

export const snowballData: SnowballData = {
  edition: 'preparation-v1',
  priorities: { next: null, moonshot: null },
  next: [
    section('채널별 현황과 병목', ['채널', '핵심 지표', '병목'], '채널별 지표와 기준일을 대조하고 있어요.'),
    section('복리 플라이휠', ['단계', '다음 단계에 남기는 자산'], '한 편의 성과가 다음 제작으로 이어지는 경로를 정리하고 있어요.'),
    section('후보 비교', ['후보', '기대 효과', '실행 비용'], '같은 기준으로 비교할 후보를 모으고 있어요.'),
    section('최종 원띵', ['선택', '이유'], '우선순위가 확정되면 선택 근거가 여기에 표시돼요.'),
    section('이번에 안 할 일', ['보류할 일', '이유'], '원띵을 위해 보류할 작업을 추리고 있어요.'),
    section('7일 · 30일 · 90일 로드맵', ['시점', '목표', '확인할 결과'], '기간별 목표와 확인할 결과를 정리하고 있어요.'),
    section('계속할 기준과 멈출 기준', ['판단', 'Go / Kill 기준'], '실험을 계속하거나 멈출 조건을 정리하고 있어요.'),
  ],
  moonshot: [
    section('뒤집어 볼 전제', ['현재 전제', '뒤집은 전제'], '현재 제작 방식이 기대고 있는 전제를 살펴보고 있어요.'),
    section('10배 성장을 노리는 가설', ['가설', '검증할 변화'], '작은 실험으로 가를 수 있는 가설을 모으고 있어요.'),
    section('최우선 문샷', ['선택', '이유'], '첫 실험이 정해지면 선정 이유가 여기에 표시돼요.'),
    section('72시간~2주 실험', ['기간', '행동', '관찰할 신호'], '실험의 최소 단위와 관찰 기간을 정리하고 있어요.'),
    section('기존 제작에 적용할 점', ['관찰 결과', '적용할 단계'], '실험 결과를 어느 제작 단계에 반영할지 정리하고 있어요.'),
  ],
  method: [
    section('스노우볼 진단', ['질문', '확인할 근거'], '성과가 다음 작업에 쌓이는지 확인할 질문을 정리하고 있어요.'),
    section('원띵 스코어카드', ['항목', '채점 기준'], '후보를 같은 눈높이에서 평가할 기준을 정리하고 있어요.'),
    section('문샷 운영 규약', ['점검 항목', '판단 기준'], '아이디어를 검증 가능한 실험으로 옮기는 기준을 정리하고 있어요.'),
    section('주간 · 월간 · 분기 점검', ['주기', '점검할 일'], '다시 판단할 시점과 기록 항목을 정리하고 있어요.'),
  ],
  prompt: '지난주 채널별 지표와 제작 시간을 바탕으로 가장 큰 병목을 짚어 줘. 다음 7일에 집중할 일 하나와 72시간 안에 검증할 문샷 가설 하나를 골라 줘. 각각 선택 근거, 첫 행동, 계속하거나 멈출 기준을 적고 부족한 근거를 표시해 줘.',
  actions: [
    { id: 'baseline', track: '원띵 준비', title: '지난주 채널별 성과와 제작 시간을 한곳에 적기' },
    { id: 'experiment', track: '문샷 준비', title: '첫 실험에서 확인할 가설과 관찰할 신호를 한 줄로 적기' },
  ],
};
