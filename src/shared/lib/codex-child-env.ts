import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The environment a codex CLI child may inherit. It needs where the user's login
 * lives (HOME, CODEX_HOME), a usable PATH and the proxy/CA settings of the caller;
 * nothing that carries an API key or a parent agent's session id is passed on.
 */
const CODEX_CHILD_ENV = [
  "HOME",
  "CODEX_HOME",
  "PATH",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "SYSTEMROOT",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CODEX_CA_CERTIFICATE",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "all_proxy",
  "no_proxy",
] as const;

/**
 * A copy of the CODEX_CHILD_ENV variables `source` defines. One list serves every
 * codex child (workflow SDK jobs, image analysis, meeting notes) so a variable a
 * job needs cannot be present in one path and missing in another.
 */
export function codexChildEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of CODEX_CHILD_ENV)
    if (source[name] !== undefined) env[name] = source[name];
  return env;
}

/** Where the user's CLIs live when they were installed without root. */
export function userBinDirs(home = os.homedir()): string[] {
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local/bin"),
    path.join(home, ".npm-global/bin"),
    path.join(home, ".volta/bin"),
    path.join(home, ".bun/bin"),
  ];
}

/**
 * Prepends the user install dirs that exist and are not already in PATH.
 *
 * An app launched from Finder/Dock gets launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`),
 * so a Homebrew, volta, bun or npm install of codex is not found; the same holds for
 * codex spawned by the analysis child. Entries already in PATH keep their order, so an
 * explicit PATH from the caller wins. An empty entry is dropped: it would put the
 * working folder on PATH.
 */
export function withUserBinDirs(
  env: NodeJS.ProcessEnv,
  exists: (dir: string) => boolean = existsSync,
  home = os.homedir(),
): NodeJS.ProcessEnv {
  const current = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const extra = userBinDirs(home).filter(
    (dir) => !current.includes(dir) && exists(dir),
  );
  if (!extra.length) return env;
  return { ...env, PATH: [...extra, ...current].join(path.delimiter) };
}
