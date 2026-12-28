import { useState } from "react";
import { featureCredit, type ApiCredit } from "../../../domain/credit/api-credit";
import type { MeetingNotesBridge, MeetingResult } from "../../../domain/transcription/meeting-notes";
import "./meeting-notes.css";

const labels = { openai: "OpenAI", claude: "Claude", "codex-session": "Codex 세션" };

/** Meeting notes is one feature on the shared API credit; the balance lives in the sidebar. */
export function MeetingNotesPanel({ bridge, credits, load, onConnect }: {
  bridge: MeetingNotesBridge; credits: ApiCredit[]; load(): Promise<void>;
  /** Opens the settings at the OpenAI key. */
  onConnect(): void;
}) {
  const [context, setContext] = useState("");
  const [transcript, setTranscript] = useState("");
  const [result, setResult] = useState<MeetingResult>();
  const [consent, setConsent] = useState(false);
  const [allowCodexSession, setAllowCodexSession] = useState(false);
  const [busy, setBusy] = useState<"audio" | "text" | null>(null);
  const [error, setError] = useState("");
  async function run(kind: "audio" | "text") {
    if (busy || !consent) return;
    setBusy(kind);
    setError("");
    try {
      if (kind === "audio") {
        const response = await bridge.transcribe(context);
        if (response?.empty) setError("말소리를 찾지 못했어요. 전사 요청은 정상 처리됐고 결과가 비어 있어요.");
        else if (response) { setTranscript(response.text); setResult(undefined); }
      } else {
        setResult(undefined);
        setResult(await bridge.summarize({ context, transcript, allowCodexSession }));
      }
    } catch (e) {
      setError((e instanceof Error ? e.message : "처리에 실패했어요.").replace(/^Error invoking remote method '[^']+': Error: /, ""));
    } finally { setBusy(null); await load(); }
  }
  const openaiEnabled = Boolean(featureCredit(credits, "openai", "meeting-notes")?.callable);
  // An empty list is still being read, not a missing key.
  const keyMissing = credits.find(item => item.provider === "openai")?.reason === "no-key";
  const notesEnabled = openaiEnabled || Boolean(featureCredit(credits, "claude", "meeting-notes")?.callable) || allowCodexSession;
  return (
    <details className="meeting-panel">
      <summary>
        <span className="meeting-panel-title">전사·회의록</span>
      </summary>
      <div className="meeting-panel-body">
        <p>음성은 OpenAI로만 전사해요. 기록은 OpenAI → Claude 순서로 시도해요. 잔액은 미리 확인하지 않고 키가 있으면 바로 보내요.</p>
        <label>회의 맥락·용어 <input value={context} maxLength={4000} onChange={event => setContext(event.target.value)} disabled={!!busy} /></label>
        <label>전사 원문 <textarea value={transcript} rows={5} placeholder="전사된 텍스트를 붙여넣거나 음성 파일을 선택하세요" onChange={event => setTranscript(event.target.value)} disabled={!!busy} /></label>
        {transcript.length > 48_000 && <p role="status">요약하려면 전사 원문을 48,000자 이하로 나눠주세요.</p>}
        <label className="meeting-check"><input type="checkbox" checked={consent} disabled={!!busy} onChange={event => setConsent(event.target.checked)} />
          선택한 음성 또는 입력한 텍스트를 해당 AI 제공자에게 보내는 데 동의해요.
        </label>
        <label className="meeting-check"><input type="checkbox" checked={allowCodexSession} disabled={!!busy} onChange={event => setAllowCodexSession(event.target.checked)} />
          API로 회의록을 만들 수 없으면 기존 Codex 구독 세션 사용
        </label>
        {keyMissing && <p className="meeting-key">
          음성을 전사하려면 OpenAI API 키가 필요해요. <button type="button" className="secondary" onClick={onConnect}>설정에서 연결</button>
        </p>}
        <div className="meeting-actions">
          <button type="button" className="secondary" disabled={!!busy || !consent || !openaiEnabled} onClick={() => void run("audio")}>음성 선택·전사</button>
          <button type="button" className="primary" disabled={!!busy || !consent || !notesEnabled || !transcript.trim() || transcript.length > 48_000} onClick={() => void run("text")}>회의록 만들기</button>
          <button type="button" className="secondary" disabled={!!busy} onClick={() => void load()}>잔액 표시 새로고침</button>
        </div>
        {busy && <p role="status">{busy === "audio" ? "음성 파일 전사 중…" : "회의록 작성 중…"}</p>}
        {error && <p role="alert">{error}</p>}
        {result && <label>회의록 · {labels[result.provider]}<textarea readOnly rows={9} value={result.text} /></label>}
      </div>
    </details>
  );
}
