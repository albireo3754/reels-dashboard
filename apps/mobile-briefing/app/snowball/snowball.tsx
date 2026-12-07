'use client';

import { useEffect, useRef, useState } from 'react';
import type { SnowballData, StrategySection } from '../../lib/snowball-data';

const tabs = [
  { id: 'next', label: '원띵', heading: '지금 집중할 한 가지' },
  { id: 'moonshot', label: '문샷', heading: '작게 시작할 문샷 실험' },
  { id: 'method', label: '방법론', heading: '다음 원띵을 고르는 법' },
  { id: 'actions', label: '체크리스트', heading: '이번 주 실행할 일' },
] as const;

function Sections({ sections }: { sections: StrategySection[] }) {
  return sections.map((section, index) => (
    <details className="snow-section" key={section.title} open={index === 0}>
      <summary>{section.title}</summary>
      {section.rows.length ? (
        <div className="snow-table"><table>
          <thead><tr>{section.columns.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{section.rows.map((row, i) => <tr key={i}>{row.map((value, j) => <td key={j}>{value}</td>)}</tr>)}</tbody>
        </table></div>
      ) : <p>{section.empty}</p>}
    </details>
  ));
}

function Prompt({ text }: { text: string }) {
  const [feedback, setFeedback] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback('복사했어요.');
    } catch {
      setFeedback('본문을 길게 누르거나 선택해서 복사해 주세요.');
    }
  }
  return <section className="snow-prompt"><h3>다음 점검에 쓸 프롬프트</h3><p>{text}</p>
    <button type="button" onClick={copy}>프롬프트 복사</button> <span role="status">{feedback}</span>
  </section>;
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
      <span><small>{action.track}</small>{action.title}</span></label>)}
    {notice && <p role="status">{notice}</p>}
  </div>;
}

export function Snowball({ data, storageKey }: { data: SnowballData; storageKey: string }) {
  const [active, setActive] = useState(0);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const tab = tabs[active];
  return <div className="snow-shell">
    <header className="snow-header"><a href="/">로지 제작 브리핑</a><h1>스노우볼 전략</h1></header>
    <aside className="snow-priorities" aria-label="우선순위 요약">
      <div><span>다음 원띵 1순위</span><strong>{data.priorities.next ?? '선정 대기'}</strong></div>
      <div><span>문샷 원띵 1순위</span><strong>{data.priorities.moonshot ?? '선정 대기'}</strong></div>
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
        {item.id === 'actions' ? <Checklist actions={data.actions} storageKey={storageKey} />
          : <Sections sections={data[item.id]} />}
        {item.id === 'method' && <Prompt text={data.prompt} />}
      </section>)}
    </main>
  </div>;
}
