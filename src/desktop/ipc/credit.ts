import { apiCreditObservationInput } from "../../backend/credit/api-credit";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerCredit(handle: Handle, { creditGuard }: IpcContext) {
  handle(channels.apiCredits.list, () => creditGuard.credits());
  handle(channels.apiCredits.record, (input: unknown) => creditGuard.recordObservation(apiCreditObservationInput.parse(input)));
}
