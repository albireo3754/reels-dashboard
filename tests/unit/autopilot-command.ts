import { runCommand, type Scope } from "../../src/agent/cli/command";
import { autopilot, type AutopilotCall } from "../../src/agent/cli/offline/autopilot";

/** `reels autopilot <args>` with injected clock, models and Keychain. */
export const autopilotCommand = (
  args: string[],
  ctx: AutopilotCall["ctx"],
  scope: Pick<Scope, "readOnly" | "inFlight">,
  deps: AutopilotCall["deps"],
) => runCommand(autopilot, args, scope, () => ({ ctx, deps, scope }));
