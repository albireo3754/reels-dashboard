import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { localFailure } from "./briefing-draft-error";

const run = promisify(execFile);

/** The briefing site and the service token it accepts from this Mac. */
export type Credential = { url: string; token: string };
export type CredentialSource = {
  /** Injected address (REELS_BRIDGE_URL) and private key file (REELS_BRIDGE_KEY_FILE). They replace the Keychain and go together. */
  url?: string;
  keyFile?: string;
  /** The Keychain helper program, or null when this checkout has none. */
  helper: string | null;
  /** The Keychain account. Without one, the bridge LaunchAgent names it. */
  account?: string;
};

export const bridgeAgent = "com.rosy.reels-mobile-bridge";
/** The Keychain account the bridge LaunchAgent passes to bridge.mjs. */
async function bridgeAccount() {
  const plist = path.join(homedir(), "Library/LaunchAgents", bridgeAgent + ".plist");
  try {
    const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]);
    const args: unknown = JSON.parse(stdout).ProgramArguments;
    if (Array.isArray(args)) {
      const index = args.findIndex((arg) => typeof arg === "string" && arg.endsWith("mobile-briefing/bridge.mjs"));
      const account = index < 0 ? undefined : args[index + 1];
      if (typeof account === "string" && account) return account;
    }
  } catch {}
  return null;
}

export const credentialUnavailable = (message: string) => localFailure("CREDENTIAL_UNAVAILABLE", message);

/** The same sources as scripts/mobile-briefing/bridge.mjs: an injected URL and key file, or the Keychain helper. */
export async function readBridgeCredential({ url, keyFile, helper, account: given }: CredentialSource): Promise<Credential> {
  if (url || keyFile) {
    if (!url || !keyFile) throw credentialUnavailable("REELS_BRIDGE_URL and REELS_BRIDGE_KEY_FILE go together.");
    const info = await lstat(keyFile).catch(() => null);
    if (!info?.isFile() || info.mode & 0o077) throw credentialUnavailable("REELS_BRIDGE_KEY_FILE must be a private (0600) regular file.");
    const token = (await readFile(keyFile, "utf8")).trim();
    if (!token) throw credentialUnavailable("REELS_BRIDGE_KEY_FILE is empty.");
    return { url, token };
  }
  const account = given || (await bridgeAccount());
  if (!helper || !account) throw credentialUnavailable("The mobile bridge is not set up on this Mac: no Keychain helper or no bridge LaunchAgent.");
  try {
    const { stdout } = await run(helper, ["read", account], { maxBuffer: 64 * 1024 });
    const value = JSON.parse(stdout) as Partial<Credential>;
    if (typeof value.url !== "string" || typeof value.token !== "string" || !value.token) throw new Error("incomplete");
    return { url: value.url, token: value.token };
  } catch {
    // The helper's own output can name the account; none of it is repeated.
    throw credentialUnavailable("The Keychain helper could not read the bridge credential.");
  }
}
