import { stat } from "node:fs/promises";
import path from "node:path";
import { readBridgeCredential } from "../../../backend/briefing/bridge-credential";
import { CardCallFailed, type Card, type DashboardCards } from "../../../backend/briefing/briefing-draft-card";
import { previewTools } from "../../../engine/media/preview-video";
import { errorMessage } from "../../../shared/lib/errors";
import type { CliIO } from "../tool-input";

type Origin = Pick<CliIO, "env" | "script">;

/** The checkout this CLI runs from: dist-cli/reels.mjs or src/agent/cli/main.ts both sit under it. */
async function repositoryRoot(script: string | undefined) {
  let folder = script ? path.dirname(script) : process.cwd();
  for (let depth = 0; depth < 6; depth++) {
    if (await stat(path.join(folder, "scripts/mobile-briefing/bridge.mjs")).then((info) => info.isFile(), () => false)) return folder;
    const parent = path.dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return null;
}

const inRepository = async (script: string | undefined, file: string) => {
  const root = await repositoryRoot(script);
  return root ? path.join(root, file) : null;
};

/** The editor runtime's ffprobe and FFmpeg, the ones the bridge's preview worker runs. */
export async function editorMedia({ env, script }: Origin) {
  const runtime = await inRepository(script, "native/editor-engine/.build/runtime/bin");
  return previewTools(
    env.REELS_PREVIEW_FFMPEG ?? (runtime && path.join(runtime, "ffmpeg")),
    env.REELS_PREVIEW_FFPROBE ?? (runtime && path.join(runtime, "ffprobe")),
  );
}

export const bridgeCredential = async ({ env, script }: Origin) =>
  readBridgeCredential({
    url: env.REELS_BRIDGE_URL,
    keyFile: env.REELS_BRIDGE_KEY_FILE,
    helper: env.REELS_BRIDGE_KEYCHAIN_HELPER ?? (await inRepository(script, "artifacts/mobile-bridge/keychain")),
    account: env.REELS_BRIDGE_KEYCHAIN_ACCOUNT,
  });

export type AgentCall = (name: string, args: unknown) => Promise<unknown>;

const cardCallFailure = (error: unknown) => {
  const explicit = (error as { code?: unknown } | null)?.code, text = errorMessage(error);
  const code = typeof explicit === "string" ? explicit
    : text === "Unauthorized agent request" ? "APP_OFFLINE"
    : (/^([A-Z][A-Z0-9_]+)(?::|$)/.exec(text)?.[1] ?? "TOOL_ERROR");
  return new CardCallFailed(code, text.replace(/^[A-Z][A-Z0-9_]+:\s*/, ""));
};

/** The dashboard cards through the running app's own tools. */
export function dashboardCards(agent: AgentCall): DashboardCards {
  const call = async (name: string, args: unknown) => {
    try {
      return await agent(name, args);
    } catch (error) {
      throw cardCallFailure(error);
    }
  };
  return {
    read: async (projectId) => (await call("reels_get_content", { projectId })) as Card,
    save: (content, expectedUpdatedAt) => call("reels_upsert_content", { content, expectedUpdatedAt }),
  };
}
