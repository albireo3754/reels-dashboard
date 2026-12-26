import { readOperations } from "../../backend/scheduler/operations";
import { processAlive, processStartTime } from "../../backend/autopilot/autopilot-store";
import { computeAutopilotView } from "../../domain/autopilot/autopilot";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerAutopilot(handle: Handle, { store, planning, autopilot, fixture, backgroundQA }: IpcContext) {
  handle(channels.operations.read, () => readOperations(fixture || backgroundQA));
  // Read-only: the same queue the CLI computes. Starting or changing anything stays in `reels autopilot`.
  handle(channels.autopilot.get, async () => {
    const [snapshot, dashboard, config, state] = await Promise.all([planning.get(), store.load(), autopilot.readConfig(), autopilot.readState()]);
    return computeAutopilotView({ planning: snapshot, projects: dashboard.projects, state, config, now: new Date(), probe: { isAlive: processAlive, startedAt: processStartTime } });
  });
}
