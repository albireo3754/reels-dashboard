// Seed a disposable checkout before building the Worker for browser tests.
import { mkdir, writeFile } from 'node:fs/promises';

const directory = new URL('../lib/private/', import.meta.url);
const ids = length => Array.from({ length }, (_, index) => String(index).padStart(2, '0'));
const title = '합성 테스트';
const fixture = {
  edition: 'synthetic-playbook', generatedAt: '2000-01-01', title,
  agreedBottleneck: { name: title, summary: '테스트 요약' }, signals: [],
  priorities: { next: title, nextSubtitle: title, moonshot: title, moonshotSubtitle: title },
  oneThing: {
    executiveSummary: title, channels: [], flywheelLinks: [], scoredCandidates: [],
    nextOneThing: {
      title, subtitle: title, whyNow: [], mechanism: title, notToDo: [],
      roadmap: { week1: [], day30: [], day90: [] }, killOrGoCriteria: [],
      conditionalSecond: { title, condition: title, killRule: title },
    },
    notToDoCorrected: [], unknownMetrics: [],
  },
  moonshot: {
    moonshotThesis: title, flippedAssumptions: [], hypotheses: [], mainlineBridges: [],
    topMoonshot: { id: 'TEST', title, whyThisOne: title, corrections: [], week1ExperimentSteps: [] },
  },
  methodology: {
    title, corePhilosophy: title, modules: [], scorecard: { formula: title, criteria: [] },
    moonshotProtocol: { budgetRule: title, fiveSteps: [], fantasyVsMoonshot: [] },
    cadence: { weekly: [], monthly: [], quarterly: [] }, crossCheckDiscrepancies: [],
    reusablePrompts: [{ role: '테스트 역할', whenToUse: '테스트할 때', template: '예시 프롬프트' }],
  },
  actions: ids(10).map(id => ({ id, title: '연습 항목 ' + id, track: title, owner: title })),
  adpostPlaybook: {
    meta: { version: 'test', author: title, sources: [], privacyNote: title },
    summary: { headline: '합성 플레이북', expectation: '가정에 따른 예상 범위', measurementReality: title, biggestRisk: title },
    officialRulesTop5: ids(5).map(id => '테스트 규칙 ' + id),
    hardBansTop5: ids(5).map(id => '테스트 금지 사항 ' + id),
    setupChecklist: ids(10).map(id => ({ id: 'TEST-SC-' + id, item: '연습 점검 ' + id, owner: title, timing: title, status: title, note: title })),
    immediateSafeTips: [{ title, detail: title, grade: title }],
    experiments: ids(9).map((id, order) => ({
      id: 'TEST-EXP-' + id, order, title: '연습 실험 ' + id, category: '예시 분류',
      evidenceGrade: '테스트 근거', hypothesis: '연습 가설 ' + id, singleVariable: '연습 변수',
      control: '비교 조건', targetAndV3Hook: '연습 글', primaryMetric: '연습 지표',
      secondaryMetric: '보조 지표', duration: '테스트 기간', passRule: '테스트 통과 조건',
      failRollbackRule: '테스트 원복 조건', userMinutes: '테스트 시간', riskGuardrail: '테스트 안전장치',
    })),
    officialExtensions: [{ name: '연습 프로그램', fitForRosy: title, terms: title, nextStep: title }],
    mythsRejected: [{ myth: '연습 항목', whyRejected: '검증 근거 부족' }], checklistPatch: [],
  },
};
await mkdir(directory, { recursive: true });
await writeFile(new URL('snowball.json', directory), JSON.stringify(fixture), { flag: 'wx' });
