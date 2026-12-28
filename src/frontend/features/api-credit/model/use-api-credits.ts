import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiCredit, ApiCreditBridge, ApiCreditObservation } from "../../../../domain/credit/api-credit";

/** The shared credit list, refreshed every 30 s and right after a balance is entered. */
export function useApiCredits(bridge?: ApiCreditBridge) {
  const [credits, setCredits] = useState<ApiCredit[]>([]);
  // Ignore late reads, including reads started while a save was in flight.
  const revision = useRef(0);
  const load = useCallback(async () => {
    if (!bridge) return;
    const request = ++revision.current;
    const next = await bridge.list().catch(() => []);
    if (request === revision.current) setCredits(next);
  }, [bridge]);
  useEffect(() => {
    if (!bridge) return;
    const refresh = () => void load();
    const onVisibility = () => { if (!document.hidden) refresh(); };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      revision.current++;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [bridge, load]);
  const record = useCallback(async (input: ApiCreditObservation) => {
    if (!bridge) throw new Error("이 화면에서는 잔액을 입력할 수 없어요.");
    const next = await bridge.record(input);
    revision.current++;
    setCredits(next);
    return next;
  }, [bridge]);
  return { credits, load, record: bridge ? record : undefined };
}
export type ApiCredits = ReturnType<typeof useApiCredits>;
