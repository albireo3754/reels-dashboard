import { useEffect, useRef, useState } from "react";
import type { ApiCredit, ApiCreditObservation, ApiCreditReason, CreditProvider } from "../../../../domain/credit/api-credit";
import type { ApiCredits } from "../model/use-api-credits";
import "./api-credit.css";

const labels: Record<CreditProvider, string> = { openai: "OpenAI", claude: "Claude" };
const providers = ["openai", "claude"] as const;
const money = (value: number) => new Intl.NumberFormat("ko-KR", { style: "currency", currency: "USD" }).format(value);
const when = (iso: string) => new Date(iso).toLocaleString("ko-KR");
const day = (iso?: string) => iso ? new Date(iso).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" }) : "";
/** Short reasons for the sidebar; the dialog says what to do about each. */
const reasonLabel: Record<ApiCreditReason, string> = {
  "no-observation": "잔액 미입력",
  "stale-observation": "확인 후 8일 지남",
  "credit-expired": "크레딧 만료",
  "invalid-observation": "입력값 오류",
  "invalid-ledger": "사용 기록 오류",
  "no-key": "API 키 없음",
};
const consoleUrl: Record<CreditProvider, string> = {
  openai: "platform.openai.com/settings/organization/billing/credit-grants",
  claude: "platform.claude.com/spending/billing",
};
function reasonDetail(credit: ApiCredit | undefined, provider: CreditProvider): string {
  switch (credit?.reason) {
    case "stale-observation": return `${day(credit.observedAt)}에 확인한 잔액이 8일을 넘겨 표시하지 않아요. 호출은 그대로 나가요. 콘솔에서 지금 잔액을 확인해 다시 입력하면 다시 보여요.`;
    case "credit-expired": return `${day(credit.expiresAt)}에 크레딧이 만료됐어요. 새 크레딧을 받았으면 그 잔액과 만료 시각을 입력하세요.`;
    case "invalid-observation": return "저장된 잔액 입력을 읽을 수 없어요. 콘솔 잔액을 다시 입력하면 바로잡혀요.";
    case "invalid-ledger": return "로컬 사용 기록(예약·정산 원장)을 읽을 수 없어 잔액을 계산하지 않았어요.";
    case "no-key": return `쓸 수 있는 ${labels[provider]} API 키가 없어 유료 기능을 쓸 수 없어요.`;
    case "no-observation": return "아직 콘솔 잔액을 입력하지 않았어요.";
    default: return "";
  }
}

function CreditRing({ credit, provider }: { credit?: ApiCredit; provider: CreditProvider }) {
  const total = credit?.totalUsd, remaining = credit?.remainingUsd;
  const percent = total && remaining !== undefined ? Math.max(0, Math.min(100, remaining / total * 100)) : null;
  const reason = credit?.reason ? reasonLabel[credit.reason] : "";
  const caption = percent === null ? `잔액 확인 안 됨${reason ? " · " + reason : ""}` :
    `${credit?.status === "estimated" ? "로컬 추정" : "확인한 잔액"} · ${money(remaining!)} / ${money(total!)}`;
  const inference = credit?.inferredGrant ? " · 구독분 추정" : "";
  const off = credit?.enabled ? "" : !reason ? " · 호출 꺼짐" : percent === null ? "" : ` · 호출 꺼짐(${reason})`;
  return (
    <span className="api-credit" title={`${labels[provider]} · ${caption}${inference}${credit?.observedAt ? " · " + when(credit.observedAt) : ""}`}>
      <svg viewBox="0 0 36 36" width="34" height="34" aria-hidden="true">
        <circle cx="18" cy="18" r="15" stroke="currentColor" opacity=".21" strokeWidth="3" fill="none" />
        {percent !== null && <circle cx="18" cy="18" r="15" pathLength="100" stroke="currentColor" strokeWidth="3"
          fill="none" strokeDasharray={`${percent} 100`} transform="rotate(-90 18 18)" />}
        <text x="18" y="21" textAnchor="middle">{percent === null ? "?" : Math.floor(percent)}</text>
      </svg>
      <span>
        <strong>{labels[provider]}</strong>
        {credit?.observedAt && <small>콘솔 확인 <time dateTime={credit.observedAt}>
          {new Date(credit.observedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}
        </time></small>}
        <small>{caption}{inference}{off}</small>
      </span>
    </span>
  );
}

/** datetime-local value in local time, for prefilling an ISO instant. */
function localInput(iso?: string) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function CreditDialog({ provider, credit, record, onConnect, onClose }: {
  provider: CreditProvider; credit?: ApiCredit;
  record: (input: ApiCreditObservation) => Promise<ApiCredit[]>; onConnect(): void; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const connect = useRef<HTMLButtonElement>(null);
  // A balance does not turn anything on without a key, so connecting one comes first.
  const noKey = credit?.reason === "no-key";
  const [total, setTotal] = useState(credit?.totalUsd !== undefined ? String(credit.totalUsd) : "");
  const [remaining, setRemaining] = useState("");
  const [expires, setExpires] = useState(credit?.reason === "credit-expired" ? "" : localInput(credit?.expiresAt));
  const [exclusive, setExclusive] = useState(credit?.exclusiveSpend ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); connect.current?.focus(); }, []);
  async function save() {
    const totalUsd = Number(total), remainingUsd = Number(remaining), at = Date.parse(expires);
    if (!total.trim() || !(totalUsd > 0)) return setError("총 크레딧을 달러로 입력하세요.");
    if (!remaining.trim() || !(remainingUsd >= 0) || remainingUsd > totalUsd) return setError("남은 잔액은 0 이상, 총 크레딧 이하로 입력하세요.");
    if (!Number.isFinite(at)) return setError("만료 시각을 입력하세요.");
    setBusy(true); setError("");
    try {
      const next = await record({ provider, totalUsd, remainingUsd, expiresAt: new Date(at).toISOString(), exclusiveSpend: exclusive });
      const pending = next.find(item => item.provider === provider)?.unsettledCalls ?? 0;
      // Saved either way; a call still in flight may be missing from the console figure.
      if (pending > 0) return setNotice(`저장했어요. 최근 15분 안에 정산되지 않은 호출 ${pending}건이 있어 콘솔 잔액에 아직 안 잡혔을 수 있어요. 몇 분 뒤 잔액을 다시 확인해 입력하면 맞춰져요.`);
      onClose();
    } catch (e) {
      setError((e instanceof Error ? e.message : "저장하지 못했어요.").replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, ""));
    } finally { setBusy(false); }
  }
  const detail = reasonDetail(credit, provider);
  return (
    <dialog ref={dialog} className="ui-dialog api-credit-dialog" aria-labelledby="api-credit-dialog-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
      <form noValidate onSubmit={event => { event.preventDefault(); if (!busy && !notice) void save(); }}>
        <h2 id="api-credit-dialog-title">{labels[provider]} API 크레딧</h2>
        {detail && <p role="status">{detail}</p>}
        {noKey && <button ref={connect} type="button" className="primary api-credit-connect" onClick={onConnect} disabled={busy}>설정에서 API 키 연결</button>}
        {credit?.observedRemainingUsd !== undefined && credit.observedAt && (
          <p>
            마지막 확인 <time dateTime={credit.observedAt}>{when(credit.observedAt)}</time>
            {" · 콘솔 잔액 "}{money(credit.observedRemainingUsd)}
            {credit.status === "estimated" && credit.remainingUsd !== undefined &&
              <> · 로컬 추정 잔액 {money(credit.remainingUsd)}</>}
            {credit.inferredGrant && <> · 금액과 결제 주기로 구독 지급분을 추정했어요.</>}
          </p>
        )}
        <p><code>{consoleUrl[provider]}</code>에서 확인한 잔액을 입력하면 지금 시각부터 8일 동안 표시해요.</p>
        <label>총 크레딧(USD) <input inputMode="decimal" value={total} onChange={e => setTotal(e.target.value)} disabled={busy} /></label>
        <label>남은 잔액(USD) <input inputMode="decimal" value={remaining} onChange={e => setRemaining(e.target.value)} disabled={busy} autoFocus={!noKey} /></label>
        <label>만료 시각 <input type="datetime-local" value={expires} onChange={e => setExpires(e.target.value)} disabled={busy} /></label>
        <label className="api-credit-check"><input type="checkbox" checked={exclusive} onChange={e => setExclusive(e.target.checked)} disabled={busy} />
          이 크레딧은 이 앱에서만 써요(기록용). 체크나 잔액 입력과 상관없이 유료 호출은 나가요. 다른 도구와 같이 쓰면 남은 잔액이 실제보다 많게 보일 수 있어요.
        </label>
        {credit && credit.features.length > 0 && (
          <table className="api-credit-features">
            <caption>이 크레딧을 쓰는 기능</caption>
            <thead><tr><th scope="col">기능</th><th scope="col">상태</th><th scope="col">확인 뒤 사용</th></tr></thead>
            <tbody>
              {credit.features.map(feature => (
                <tr key={feature.id}>
                  <th scope="row">{feature.label}</th>
                  <td title={feature.switchName}>{feature.on === null ? (feature.callable ? "CLI에서 켬" : "꺼짐")
                    : feature.callable ? "켜짐" : feature.on ? "키 없음" : `꺼짐 · ${feature.switchName}`}</td>
                  <td>{money(feature.spentUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="api-credit-actions">
          {notice
            ? <button type="button" className={noKey ? "secondary" : "primary"} onClick={onClose}>닫기</button>
            : <>
              <button type="button" className="secondary" onClick={onClose} disabled={busy}>취소</button>
              <button type="submit" className={noKey ? "secondary" : "primary"} disabled={busy}>{busy ? "저장 중…" : "저장"}</button>
            </>}
        </div>
      </form>
    </dialog>
  );
}

/** Sidebar rings for the shared credit; a ring opens the balance entry for that provider. */
export function ApiCreditSidebar({ credits, record, load, onConnect }: ApiCredits & {
  /** Opens the settings at this provider's key. */
  onConnect: (provider: CreditProvider) => void;
}) {
  const [editing, setEditing] = useState<CreditProvider | null>(null);
  return <section className="sidebar-credits" aria-label="API 크레딧 잔액">
    <button className="api-credit-button credit-refresh" type="button" aria-label="API 크레딧 새로고침"
      title="저장된 잔액과 사용 기록 다시 읽기" onClick={() => void load()}>
      <span aria-hidden="true">↻</span> <span>잔액 새로고침</span>
    </button>
    {providers.map(provider => {
      const credit = credits.find(item => item.provider === provider);
      // The name replaces the text inside the button, so it has to say this itself.
      const name = `${labels[provider]} 잔액 입력${credit?.reason === "no-key" ? ", API 키 없음" : ""}`;
      return record
        ? <button key={provider} type="button" className="api-credit-button" title={name}
          aria-label={name} onClick={() => setEditing(provider)}>
          <CreditRing provider={provider} credit={credit} />
        </button>
        : <CreditRing key={provider} provider={provider} credit={credit} />;
    })}
    {record && editing && <CreditDialog key={editing} provider={editing} record={record}
      credit={credits.find(item => item.provider === editing)} onClose={() => setEditing(null)}
      onConnect={() => { setEditing(null); onConnect(editing); }} />}
  </section>;
}
