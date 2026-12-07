'use client';

import { useEffect, useState } from 'react';

import {draftPath, draftVideoPath, draftCoverPath, type DraftManifest} from '@briefing/model';

export function CardDraft({ contentId }: { contentId: string }) {
  const path = draftPath(contentId);
  const [draft, setDraft] = useState<DraftManifest | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const res = await fetch(path, { signal: controller.signal, cache: 'no-store' });
      if (res.status === 404) return;
      if (!res.ok) throw new Error('Draft unavailable');
      const data: DraftManifest = await res.json();
      if (!controller.signal.aborted) setDraft(data);
    }
    load().catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [path]);
  if (error) return <p role="status">현재 검토본을 불러오지 못했어요. 카드를 다시 열어 주세요.</p>;
  if (!draft) return null;
  return <section aria-label="현재 검토본" className="card-draft">
    <h3>현재 검토본</h3>
    <video aria-label="검토본 재생" controls playsInline preload="none" src={draftVideoPath(contentId, draft.revision)}
      poster={draft.hasCover ? draftCoverPath(contentId, draft.revision) : undefined}
      onError={() => setError(true)} />
    {draft.copy?.split(/\n\s*\n/).filter(Boolean).map((block, i) => {
      const heading = /^#{1,6}\s+([^\n]+)$/.exec(block);
      return heading ? <h4 key={i}>{heading[1]}</h4> : <p key={i}>{block}</p>;
    })}
  </section>;
}
