/** The bin folder rules and PATH composition live in one place for every user tool. */
export { userBinDirs, withUserBinDirs } from "./executable-path";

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
