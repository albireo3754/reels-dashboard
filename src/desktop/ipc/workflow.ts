import { workflowAction } from "../../domain/workflow/workflow";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerWorkflow(handle: Handle, { workflowHost, requestWorkflow }: IpcContext) {
  handle(channels.workflow.request, (action, input) => requestWorkflow(workflowAction.parse(action), input));
  handle(channels.workflow.hostStatus, () => workflowHost.status());
}
