import { useCallback, useEffect, useState } from "react";
import type { ApiCredit, ApiCreditBridge, ApiCreditObservation } from "../../../../domain/credit/api-credit";

/** The shared credit list, refreshed every 30 s and right after a balance is entered. */
export function useApiCredits(bridge?: ApiCreditBridge) {
  const [credits, setCredits] = useState<ApiCredit[]>([]);
  const load = useCallback(async () => {
    if (!bridge) return;
    try { setCredits(await bridge.list()); } catch { setCredits([]); }
  }, [bridge]);
  useEffect(() => {
    if (!bridge) return;
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [bridge, load]);
  const record = useCallback(async (input: ApiCreditObservation) => {
    if (!bridge) throw new Error("이 화면에서는 잔액을 입력할 수 없어요.");
    const next = await bridge.record(input);
    setCredits(next);
    return next;
  }, [bridge]);
  return { credits, load, record: bridge ? record : undefined };
}
export type ApiCredits = ReturnType<typeof useApiCredits>;
