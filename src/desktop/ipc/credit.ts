import { apiCreditObservationInput } from "../../backend/credit/api-credit";
import { apiKeyInput, apiKeyProviderInput } from "../../backend/credit/official-key";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

/** A schema error can repeat what was sent, and here that may be a key. */
function checked<T>(result: { success: true; data: T } | { success: false }): T {
  if (!result.success) throw new Error("API 키 요청을 읽을 수 없어요.");
  return result.data;
}

export function registerCredit(handle: Handle, { creditGuard, fixture }: IpcContext) {
  handle(channels.apiCredits.list, () => creditGuard.credits());
  handle(channels.apiCredits.record, (input: unknown) => creditGuard.recordObservation(apiCreditObservationInput.parse(input)));
  const refuseInDemo = () => { if (fixture) throw new Error("UNSUPPORTED: 데모 화면에서는 API 키를 바꿀 수 없어요."); };
  handle(channels.apiCredits.keys, () => fixture ? [] : creditGuard.keys.status());
  handle(channels.apiCredits.saveKey, (input: unknown) => {
    refuseInDemo();
    const { provider, value } = checked(apiKeyInput.safeParse(input));
    return creditGuard.keys.save(provider, value);
  });
  handle(channels.apiCredits.removeKey, (provider: unknown) => {
    refuseInDemo();
    return creditGuard.keys.remove(checked(apiKeyProviderInput.safeParse(provider)));
  });
}
