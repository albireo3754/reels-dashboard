import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerPlanning(handle: Handle, { planning }: IpcContext) {
  handle(channels.planning.get, () => planning.get());
  handle(channels.planning.update, (input: unknown) => planning.update(input));
}
