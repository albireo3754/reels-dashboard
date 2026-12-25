// Registering and removing the Linear API key: the part of the Linear connection that needs a person at a terminal.
import { linearToolsOf, refreshLinearCopy } from "../../../backend/autopilot/autopilot-linear";
import type { AutopilotContext, AutopilotDeps } from "../../../backend/autopilot/autopilot-shared";
import { addLinearKey, keychainAccount, keychainService, removeLinearKey } from "../../../backend/planning/linear-source";
import { CliError, exitCodes } from "../outcome";
import { autopilotFailure } from "./autopilot-errors";

export interface AutopilotCommandContext extends AutopilotContext {
  /** True when stdin and stdout are a terminal. `connect-linear` runs only then. */
  interactive?: boolean;
}

const connectSteps = [
  "터미널(TTY)에서 `reels autopilot connect-linear`를 직접 실행하세요. macOS가 키 입력을 직접 받아요(입력은 화면에 보이지 않아요).",
  "키는 Linear Settings > Account > Security & access의 personal API key(읽기 전용 권한)예요. 채팅·명령줄 인자에 붙여 넣지 마세요.",
];
/**
 * `reels autopilot connect-linear`: terminal only. Runs `security add-generic-password -U -s <service> -a <account> -w`
 * with `-w` as the last argument and no value, attached to the terminal, so macOS asks for the secret itself.
 * Afterwards a dry-run refresh confirms the key and prints only the issue and state counts.
 */
export async function connectLinear(ctx: AutopilotCommandContext, deps: AutopilotDeps): Promise<unknown> {
  const { runner } = linearToolsOf(deps);
  if (!ctx.interactive)
    throw new CliError("USAGE", "connect-linear는 대화형 터미널에서만 실행해요. 이 환경에서는 키 입력을 받지 않고 아무것도 저장하지 않았어요.", { hint: connectSteps.join(" "), retry: "no" });
  const added = await addLinearKey(runner);
  if (added.code !== 0)
    throw new CliError("LINEAR_KEYCHAIN_FAILED", `security add-generic-password가 exit ${added.code ?? "none"}로 끝나 키를 저장하지 못했어요.`, { retry: "no", writeOutcome: "not_applied", exitCode: exitCodes.toolError });
  const check = await refreshLinearCopy(ctx, { dryRun: true }, deps)
    .catch((error: unknown) => { throw autopilotFailure(error, "키는 저장했지만 확인에 실패했어요. "); });
  return { connected: true, service: keychainService, account: keychainAccount, verified: true, issues: check.issues, byState: check.byState, next: ["reels autopilot refresh-linear --dry-run"] };
}

/** `reels autopilot disconnect-linear`: deletes only this tool's Keychain item. */
export async function disconnectLinear(deps: AutopilotDeps): Promise<unknown> {
  const { runner } = linearToolsOf(deps);
  const { removed, code } = await removeLinearKey(runner);
  if (removed) return { disconnected: true, service: keychainService, account: keychainAccount };
  if (code === 44) return { disconnected: false, reason: "not_found", service: keychainService, account: keychainAccount };
  throw new CliError("LINEAR_KEYCHAIN_FAILED", `security delete-generic-password가 exit ${code ?? "none"}로 끝났어요.`, { retry: "no", writeOutcome: "unknown", exitCode: exitCodes.toolError });
}
