// Running the short-lived helpers (ioreg, plutil, paseo) the runner depends on.
import { execFile } from "node:child_process";

export type Exec = (
  file: string,
  args: string[],
  opts?: { timeoutMs?: number; input?: string },
) => Promise<{ stdout: string }>;

/** Child processes get a minimal environment: no bridge key, no override paths. */
export function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
    LANG: "en_US.UTF-8",
  };
  for (const key of ["HOME", "USER", "LOGNAME", "TMPDIR"])
    if (process.env[key]) env[key] = process.env[key];
  return env;
}

export const execText: Exec = (file, args, opts = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        encoding: "utf8",
        timeout: opts.timeoutMs ?? 15000,
        killSignal: "SIGKILL",
        maxBuffer: 4 * 1024 * 1024,
        env: childEnv(),
      },
      (error, stdout) =>
        error ? reject(new Error("EXEC_FAILED")) : resolve({ stdout }),
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
