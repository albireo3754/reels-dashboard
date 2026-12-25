import type { EditorBridge } from "../../domain/editing/editor";
import { channels } from "../../middleware/ipc/channels";
import { handleMethods, type Handle, type IpcContext } from "./register";

export function registerEditing(handle: Handle, { logs, agentSession, editor, cardNews }: IpcContext) {
  handle(channels.executionLogs.list, () => logs.list());
  handleMethods(handle, channels.cardNews, cardNews);
  handleMethods(handle, channels.editor, editor as Required<EditorBridge>);
  handle(channels.agent.context, (context) => agentSession.update(context));
}
