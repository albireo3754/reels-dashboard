'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { SnowballData } from '../../lib/snowball-data';

const tabs = [
  { id: 'next', label: '원띵', heading: '지금 집중할 한 가지' },
  { id: 'moonshot', label: '문샷', heading: '작게 시작할 문샷 실험' },
  { id: 'method', label: '방법론', heading: '다음 원띵을 고르는 법' },
  { id: 'actions', label: '체크리스트', heading: '이번 주 실행할 일' },
] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <details className="snow-section"><summary>{title}</summary><div className="snow-section-body">{children}</div></details>;
}

function Card({ title, meta, children }: { title: string; meta?: string; children: ReactNode }) {
  return <article className="snow-card">{meta && <small>{meta}</small>}<h4>{title}</h4>{children}</article>;
}

function List({ items }: { items: string[] }) {
  return <ul className="snow-list">{items.map((item, i) => <li key={i}>{item}</li>)}</ul>;
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="snow-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

const linkStatus: Record<string, string> = {
  working: '작동', broken: '끊김', partial: '일부 작동', unmeasured: '측정 전', 'separated-by-design': '의도적 분리',
};

function OneThing({ data }: { data: SnowballData }) {
  const one = data.oneThing;
  const next = one.nextOneThing;
  return <>
    <div className="snow-lead"><small>합의된 병목</small><h3>{data.agreedBottleneck.name}</h3><p>{data.agreedBottleneck.summary}</p></div>
    <Section title="최종 원띵과 조건부 2순위">
      <Card title={next.title} meta="최종 원띵"><p>{data.priorities.next}</p><p>{next.subtitle}</p><p>{one.executiveSummary}</p>
        <h5>지금 시작하는 이유</h5><List items={next.whyNow} /><h5>실행 순서</h5><p>{next.mechanism}</p>
        <h5>집중을 위한 제한</h5><List items={next.notToDo} /></Card>
      <Card title={next.conditionalSecond.title} meta="조건부 2순위"><p>{data.priorities.nextSubtitle}</p>
        <Facts rows={[[ '착수 조건', next.conditionalSecond.condition ], [ '중단 기준', next.conditionalSecond.killRule ]]} /></Card>
    </Section>
    <Section title="채널별 현황과 병목">{one.channels.map(channel => <Card key={channel.name} title={channel.name} meta={channel.role}>
      <Facts rows={[[ '채널 지표', channel.metrics ], [ '수익 현황', channel.monetizationStatus ], [ '병목', channel.bottleneck ]]} /></Card>)}</Section>
    <Section title="복리 플라이휠">{one.flywheelLinks.map((link, i) => <Card key={i} title={link.from + ' → ' + link.to}
      meta={linkStatus[link.status] ?? link.status}><p>{link.note}</p></Card>)}</Section>
    <Section title="후보 비교와 스코어카드">{one.scoredCandidates.map(candidate => <Card key={candidate.id}
      title={candidate.title} meta={candidate.id + ' · ' + candidate.rank + '순위'}>
      <div className="snow-score"><strong>{candidate.score}점</strong><span>게이트 {candidate.gate}</span></div>
      <Facts rows={[[ '산식', candidate.breakdown ], [ '판정', candidate.verdict ], [ '수익 경로', candidate.revenuePath ], [ '투입', candidate.effort ]]} />
    </Card>)}</Section>
    <Section title="7일 · 30일 · 90일 로드맵">
      <Card title="첫 7일"><List items={next.roadmap.week1} /></Card><Card title="30일"><List items={next.roadmap.day30} /></Card><Card title="90일"><List items={next.roadmap.day90} /></Card>
    </Section>
    <Section title="Go / Pivot / Kill 판정">{next.killOrGoCriteria.map((rule, i) => <Card key={i} title={rule.verdict}>
      <Facts rows={[[ '조건', rule.condition ], [ '행동', rule.action ]]} /></Card>)}</Section>
    <Section title={'안 할 일 · ' + one.notToDoCorrected.length + '건'}>{one.notToDoCorrected.map(stop => <Card key={stop.item} title={stop.item}>
      <Facts rows={[[ '보류 이유', stop.why ], [ '재개 조건', stop.resumeCondition ], [ '재검토일', stop.reviewDate ]]} /></Card>)}</Section>
    <Section title={'미확인 지표 · ' + one.unknownMetrics.length + '개'}><List items={one.unknownMetrics} /></Section>
  </>;
}

function Moonshot({ data }: { data: SnowballData }) {
  const moon = data.moonshot;
  const top = moon.topMoonshot;
  const chosen = moon.hypotheses.find(hypothesis => hypothesis.id === top.id);
  return <>
    <div className="snow-lead"><small>문샷 원띵</small><h3>{top.title}</h3><p>{data.priorities.moonshot}</p><p>{data.priorities.moonshotSubtitle}</p></div>
    <Section title="첫 실험 일정과 7일 체크리스트">
      {chosen && <Card title="실험 일정"><Facts rows={[[ '일정', chosen.experiment.schedule ], [ '예산', chosen.experiment.budget ],
        [ '첫 행동', chosen.experiment.action ], [ 'Pass', chosen.experiment.passCriteria ], [ 'Fail', chosen.experiment.failCriteria ]]} /></Card>}
      <Card title="첫 7일 체크리스트"><List items={top.week1ExperimentSteps} /></Card>
    </Section>
    <Section title="최우선 문샷 선정과 보정"><p>{moon.moonshotThesis}</p><Card title={top.title} meta={top.id}><p>{top.whyThisOne}</p>
      <h5>교차 검토에서 보정한 점</h5><List items={top.corrections} /></Card></Section>
    <Section title="뒤집은 전제">{moon.flippedAssumptions.map(premise => <Card key={premise.currentPremise} title={premise.currentPremise}>
      <Facts rows={[[ '현재의 상한', premise.ceiling ], [ '뒤집은 전제', premise.invertedPremise ], [ '새 기회', premise.newGame ]]} /></Card>)}</Section>
    <Section title="10배 성장 가설과 판정">{moon.hypotheses.map(h => <Card key={h.id} title={h.title} meta={h.id + ' · ' + h.rank + '순위'}>
      <p>{h.tagline}</p><Facts rows={[[ '판별 점수', h.scorecard ], [ '처리', h.verdict ], [ '뒤집은 전제', h.flippedPremise ],
        [ '10배 성장 경로', h.mechanism10x ], [ '고유 강점', h.unfairAdvantage ], [ '수익 상한', h.revenueCeiling ],
        [ '일정', h.experiment.schedule ], [ '예산', h.experiment.budget ], [ '실험', h.experiment.action ],
        [ 'Pass', h.experiment.passCriteria ], [ 'Fail', h.experiment.failCriteria ]]} /></Card>)}</Section>
    <Section title="메인 원띵에 적용할 브리지">{moon.mainlineBridges.map((bridge, i) => <Card key={bridge.title} title={bridge.title} meta={'B' + (i + 1)}>
      <Facts rows={[[ '관찰', bridge.insight ], [ '바로 할 일', bridge.immediateAction ]]} /></Card>)}</Section>
  </>;
}

function Prompts({ prompts }: { prompts: SnowballData['methodology']['reusablePrompts'] }) {
  const [selected, setSelected] = useState(0);
  const [feedback, setFeedback] = useState('');
  const prompt = prompts[selected];
  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt.template);
      setFeedback('복사했어요.');
    } catch {
      setFeedback('아래 본문을 선택해서 복사해 주세요.');
    }
  }
  if (!prompt) return null;
  return <section className="snow-prompt"><h3>재사용 프롬프트</h3>
    <label htmlFor="snow-prompt-role">역할과 점검 주기</label><select id="snow-prompt-role" value={selected} onChange={e => {
      setSelected(Number(e.target.value)); setFeedback('');
    }}>{prompts.map((item, i) => <option key={item.role} value={i}>{item.role}</option>)}</select>
    <p>{prompt.whenToUse}</p><button type="button" onClick={copy}>프롬프트 복사</button> <span role="status">{feedback}</span>
    <details><summary>프롬프트 원문</summary><pre>{prompt.template}</pre></details>
  </section>;
}

function Method({ method }: { method: SnowballData['methodology'] }) {
  return <>
    <div className="snow-lead"><h3>{method.title}</h3><p>{method.corePhilosophy}</p></div>
    <Prompts prompts={method.reusablePrompts} />
    <Section title="스노우볼 진단과 실행 절차">{method.modules.map(item => <Card key={item.id} title={item.title} meta={item.stepNumber + '단계'}>
      <p>{item.summary}</p><h5>핵심 질문</h5><List items={item.keyQuestions} /><h5>실행 순서</h5><List items={item.frameworkSteps} />
      <h5>체크리스트</h5><List items={item.checklist} /><h5>피해야 할 방식</h5><List items={item.antiPatterns} />
    </Card>)}</Section>
    <Section title="원띵 스코어카드 공식과 기준"><p>{method.scorecard.formula}</p>{method.scorecard.criteria.map(item =>
      <Card key={item.name} title={item.name} meta={'가중치 ' + item.weight}><p>{item.description}</p><List items={item.scale1To5} /></Card>)}</Section>
    <Section title="문샷 85/15 규약과 판별표"><p>{method.moonshotProtocol.budgetRule}</p><Card title="실행 순서"><List items={method.moonshotProtocol.fiveSteps} /></Card>
      {method.moonshotProtocol.fantasyVsMoonshot.map(item => <Card key={item.dimension} title={item.dimension}>
        <Facts rows={[[ '공상', item.fantasy ], [ '검증 가능한 문샷', item.realMoonshot ]]} /></Card>)}</Section>
    <Section title="주간 · 월간 · 분기 점검"><Card title="주간"><List items={method.cadence.weekly} /></Card><Card title="월간"><List items={method.cadence.monthly} /></Card>
      <Card title="분기"><List items={method.cadence.quarterly} /></Card></Section>
    <Section title="2라운드 교차 채점과 보정">{method.crossCheckDiscrepancies.map(item => <Card key={item.topic} title={item.topic}>
      <p>{item.resolution}</p></Card>)}</Section>
  </>;
}

function Checklist({ actions, storageKey }: { actions: SnowballData['actions']; storageKey: string }) {
  const [checked, setChecked] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      setChecked(actions.filter(action => Array.isArray(saved) && saved.includes(action.id)).map(action => action.id));
    } catch {
      setNotice('저장된 체크를 불러오지 못했어요.');
    }
    setReady(true);
  }, [actions, storageKey]);

  function save(next: string[]) {
    setChecked(next);
    try {
      if (next.length) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
      setNotice('');
    } catch {
      setNotice('이 브라우저에서는 체크가 현재 화면에만 유지돼요.');
    }
  }
  return <div className="snow-checks">
    <div className="snow-check-head"><span aria-live="polite">{checked.length} / {actions.length} 완료</span>
      <button type="button" disabled={!ready || !checked.length} onClick={() => save([])}>초기화</button></div>
    {actions.map(action => <label key={action.id}><input type="checkbox" disabled={!ready}
      checked={checked.includes(action.id)} onChange={e => save(e.target.checked ? [...checked, action.id] : checked.filter(id => id !== action.id))} />
      <span><small>{action.track} · {action.owner}</small>{action.title}</span></label>)}
    {notice && <p role="status">{notice}</p>}
  </div>;
}

export function Snowball({ data, storageKey }: { data: SnowballData; storageKey: string }) {
  const [active, setActive] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const tab = tabs[active];
  return <div className="snow-shell">
    <header className="snow-header"><div className="snow-meta"><a href="/">로지 제작 브리핑</a>
      <time dateTime={data.generatedAt}>{data.generatedAt.slice(0, 10).replaceAll('-', '. ')}</time></div>
      <h1>스노우볼 전략</h1><p>{data.title}</p></header>
    <ul className="snow-signals" aria-label="이번 회차 신호등">{data.signals.map(signal => <li key={signal.label} data-state={signal.status}>
      <strong><i aria-hidden="true" />{signal.status.slice(0, 1).toUpperCase() + signal.status.slice(1)}</strong><span>{signal.label}</span><small>{signal.reason}</small>
    </li>)}</ul>
    <aside className="snow-priorities" aria-label="우선순위 요약">
      <div><small>{data.oneThing.scoredCandidates[0]?.id} · 메인 원띵</small><strong>{data.oneThing.nextOneThing.title}</strong></div>
      <div><small>{data.moonshot.topMoonshot.id} · 문샷 원띵</small><strong>{data.moonshot.topMoonshot.title.replace(data.moonshot.topMoonshot.id + '. ', '')}</strong></div>
    </aside>
    <main className="snow-main">
      <div className="snow-tabs" role="tablist" aria-label="전략 보기">{tabs.map((item, index) =>
        <button key={item.id} ref={node => { buttons.current[index] = node; }} type="button" role="tab"
          id={`tab-${item.id}`} aria-controls={`panel-${item.id}`} aria-selected={active === index}
          tabIndex={active === index ? 0 : -1} onClick={() => setActive(index)}
          onKeyDown={event => {
            const targets: Record<string, number> = { ArrowRight: (index + 1) % tabs.length,
              ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 };
            const target = targets[event.key];
            if (target === undefined) return;
            event.preventDefault();
            setActive(target);
            buttons.current[target]?.focus();
          }}>{item.label}</button>)}</div>
      {tabs.map(item => <section key={item.id} role="tabpanel" id={`panel-${item.id}`}
        aria-labelledby={`tab-${item.id}`} hidden={tab.id !== item.id} tabIndex={0}>
        <h2>{item.heading}</h2>
        {item.id === 'next' && <OneThing data={data} />}
        {item.id === 'moonshot' && <Moonshot data={data} />}
        {item.id === 'method' && <Method method={data.methodology} />}
        {item.id === 'actions' && <Checklist actions={data.actions} storageKey={storageKey} />}
      </section>)}
    </main>
  </div>;
}
