import type { Metadata } from 'next';
import { requireChatGPTUser } from '../chatgpt-auth';
import { loadSnowballEdition } from '../../lib/snowball-data';
import { Snowball } from './snowball';
import './snowball.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: '스노우볼 전략 · 로지 제작 브리핑' };

export default async function Page() {
  const user = await requireChatGPTUser('/snowball');
  const snowballData = await loadSnowballEdition();
  if (!snowballData) {
    return <main className="snow-shell"><a href="/">로지 제작 브리핑</a>
      <h1>스노우볼 전략</h1><p>이 사이트에 등록된 전략이 없습니다.</p></main>;
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(user.userId));
  const scope = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return <Snowball data={snowballData} storageKey={`rosy:snowball:${scope}:${snowballData.edition}`} />;
}
