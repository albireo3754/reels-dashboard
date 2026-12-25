import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { engines, version } from "../../../package.json";
import { AgentCallError, callAgent } from "../../middleware/agent/agent-socket";
import { agentRoot } from "../../shared/node/agent-root";
import { errorMessage } from "../../shared/lib/errors";
import { runtimeCheck, setupChecks, type Check } from "./doctor";
import { agentFailure, type ErrorDetails } from "./outcome";
import {
  localPath,
  parseOptions,
  secondsOption,
  wantsHelp,
  type CliIO,
} from "./tool-command";

export const openApp = "Open Reels Dashboard; this CLI never launches it.";
export const defaultStatusSeconds = 5;
export const maxCallSeconds = 180;

export const statusOptions = { timeout: { type: "string" } } as const;
export const statusUsage = "reels status [--timeout <s>]";
export const statusHelp = `Usage: ${statusUsage}
Reports whether the app can be called. Exit 0 even when it cannot.
Example: reels status --timeout 2`;

export const doctorUsage = "reels doctor [--timeout <s>]";
export const doctorHelp = `Usage: ${doctorUsage}
Read-only checks of why reels cannot be used right now: runtime, profile, app,
~/.local/bin/reels launcher and PATH. Each check has ok true, false or null (unknown),
and fix advice that the CLI never applies. Exit 0 whatever it finds.
Example: reels doctor`;

export type StatusScope = {
  signal: AbortSignal;
  readOnly?: boolean;
  inFlight?: ErrorDetails;
};

export function profileRoot(io: CliIO) {
  const value = io.env.REELS_USER_DATA;
  return value && !path.isAbsolute(value)
    ? localPath(value, "REELS_USER_DATA", io)
    : agentRoot(io.env);
}

function offlineReason(error: unknown) {
  if (errorMessage(error) === "Unauthorized agent request")
    return "unresponsive";
  if (!(error instanceof AgentCallError)) return undefined;
  return error.code === "APP_OFFLINE" ? error.reason : "unresponsive";
}

type AppStatus = {
  app: Record<string, unknown> & { online: boolean; reason?: string };
  userData: string | null;
  hint?: string;
};

/** The one verdict on whether the app can be called; `status` and `doctor` both report it. */
async function appStatus(
  io: CliIO,
  scope: StatusScope,
  timeoutMs: number,
): Promise<AppStatus> {
  let root: string;
  try {
    root = profileRoot(io);
  } catch (error) {
    return {
      app: { online: false, reason: "user_data_unresolved" },
      userData: null,
      hint: errorMessage(error),
    };
  }
  scope.inFlight = { retry: "safe" };
  try {
    const state = await callAgent(
      root,
      "reels_get_app_state",
      {},
      { timeoutMs, signal: scope.signal },
    );
    return { app: { online: true, ...state }, userData: root };
  } catch (error) {
    const reason = offlineReason(error);
    if (reason)
      return { app: { online: false, reason }, userData: root, hint: openApp };
    // It answered, so it is online; only its state could not be read.
    const { code, message } = agentFailure(error, () => ({}));
    return {
      app: { online: true, stateError: { code, message } },
      userData: root,
    };
  }
}

function statusTimeout(args: string[], usage: string) {
  const { timeout } = parseOptions(args, statusOptions, usage);
  return (
    secondsOption(timeout, "--timeout", maxCallSeconds) ??
    defaultStatusSeconds * 1000
  );
}

export async function runStatusCommand(
  args: string[],
  io: CliIO,
  scope: StatusScope,
) {
  scope.readOnly = true;
  if (wantsHelp(args, statusOptions)) return { data: { help: statusHelp } };
  const timeoutMs = statusTimeout(args, statusUsage);
  const { app, userData, hint } = await appStatus(io, scope, timeoutMs);
  return {
    data: {
      app,
      cli: { version },
      userData,
      ...(hint === undefined ? {} : { hint }),
    },
  };
}

/** The app check of `reels doctor`, read off the same verdict `reels status` prints. */
function appCheck({ app }: AppStatus): Check {
  if (app.online) {
    const stateError = app.stateError as { code: string } | undefined;
    return stateError
      ? {
          id: "app",
          ok: false,
          detail: `Reels Dashboard answers, but its state could not be read (${stateError.code}).`,
          fix: "Restart Reels Dashboard; see .data.app.stateError.",
        }
      : { id: "app", ok: true, detail: "Reels Dashboard answers." };
  }
  if (app.reason === "user_data_unresolved")
    return {
      id: "app",
      ok: null,
      detail: "Not checked: the profile folder is unresolved.",
    };
  return {
    id: "app",
    ok: false,
    detail: `Reels Dashboard cannot be called (${app.reason}).`,
    fix:
      app.reason === "unresponsive"
        ? "Reels Dashboard did not answer in time; wait for it to finish starting, or restart it. This CLI never launches it."
        : openApp,
  };
}

async function profileCheck({ userData, hint }: AppStatus, io: CliIO) {
  const source = io.env.REELS_USER_DATA
    ? "REELS_USER_DATA"
    : "the default profile";
  if (userData === null)
    return {
      id: "profile",
      ok: false,
      detail: hint ?? "REELS_USER_DATA could not be resolved.",
      fix: "Set REELS_USER_DATA to an absolute path.",
    } satisfies Check;
  const folder = await stat(userData).catch(() => undefined);
  return folder?.isDirectory()
    ? ({
        id: "profile",
        ok: true,
        detail: `${userData} (${source}) exists.`,
      } satisfies Check)
    : ({
        id: "profile",
        ok: false,
        detail: `${userData} (${source}) is not a folder.`,
        fix: "Check REELS_USER_DATA, or open Reels Dashboard once so it creates its profile folder.",
      } satisfies Check);
}

export async function runDoctorCommand(
  args: string[],
  io: CliIO,
  scope: StatusScope,
) {
  scope.readOnly = true;
  if (wantsHelp(args, statusOptions)) return { data: { help: doctorHelp } };
  const timeoutMs = statusTimeout(args, doctorUsage);
  const versions = io.versions ?? {
    node: process.versions.node,
    electron: process.versions.electron,
  };
  const reported = await appStatus(io, scope, timeoutMs);
  const setup = await setupChecks({
    home: io.env.HOME || homedir(),
    pathEnv: io.env.PATH,
    script: io.script,
  });
  const checks: Check[] = [
    runtimeCheck(versions, engines?.node),
    await profileCheck(reported, io),
    appCheck(reported),
    {
      id: "app_version",
      ok: null,
      detail:
        "Unknown: the app does not report its version to the CLI. The app's launcher runs the bundle shipped with the app.",
    },
    ...setup.checks,
  ];
  return {
    data: {
      healthy: checks.every(({ ok }) => ok !== false),
      checks,
      cli: {
        version,
        ...(io.script ? { bundle: io.script } : {}),
        node: versions.node,
        ...(versions.electron ? { electron: versions.electron } : {}),
      },
      userData: reported.userData,
      app: reported.app,
      launcher: setup.launcher,
      command: setup.command,
    },
  };
}
