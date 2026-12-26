import fs from "node:fs";
import path from "node:path";
import { hash } from "./identity";
import { redact, truncateCodePoints } from "./redact";
import type { Row } from "./types";
const errorPattern =
  /error|err!|fail|exception|fatal|enoent|eperm|denied|refused|timeout|constraint|syntaxerror|typeerror|cannot |unable to|not found/i;
export function extractFirstErrorLine(text: string) {
  const lines = redact(text, true)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s &&
        !/^[-=_─]+$/.test(s) &&
        !/^#{1,6}\s*(?:Error|Failure)\s*$/i.test(s),
    );
  return truncateCodePoints(
    lines.find((s) => errorPattern.test(s)) ?? lines.at(-1) ?? "",
    240,
  ).text;
}
export function commandTool(command: string | string[]): string | null {
  if (Array.isArray(command)) {
    const shell = path.basename(command[0] ?? "");
    command =
      ["bash", "zsh", "sh"].includes(shell) && /^-[lc]+$/.test(command[1] ?? "")
        ? command.slice(2).join(" ")
        : command.join(" ");
  }
  let s = command.trim();
  for (let i = 0; i < 12; i++) {
    const before = s;
    s = s
      .replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^&;]+)\s*(?:&&|;)\s*/, "")
      .replace(/^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|\S+)\s+)+/, "")
      .replace(/^env\s+(?:--\s+)?/, "")
      .replace(/^(?:\S*\/)?(?:bash|zsh|sh)\s+-[lc]+\s+(["'])([\s\S]*)\1$/, "$2")
      .replace(/^npx\s+(?:--yes\s+|-y\s+)?/, "")
      .replace(/^timeout\s+(?:--\S+\s+)*\d+(?:[smh])?\s+/, "");
    if (s === before) break;
  }
  const words = s.split(/\s+/),
    base = path.basename(words[0] ?? "").replace(/^["']|["']$/g, "");
  const name =
    base === "npm"
      ? `npm:${words[1] === "run" ? (words[2] ?? "run") : (words[1] ?? "")}`
      : base === "git"
        ? `git:${words[1] ?? ""}`
        : base;
  return /^[A-Za-z0-9._:/-]{1,64}$/.test(name) || name === "[" ? name : null;
}
export function normalizeFailure(input: {
  message?: string;
  message_redacted?: string;
  failure_kind?: string;
  tool_or_component?: string | null;
  command?: string | string[];
  error_code?: string | null;
  exit_code?: number | null;
}) {
  const message = redact(input.message ?? input.message_redacted ?? "", true);
  const short_message = extractFirstErrorLine(message);
  const denied =
    /(?:auto[- ]?review|guardian|approval).{0,100}(?:denied|reject|거절)|(?:denied|reject).{0,100}(?:auto[- ]?review|approval)/is.test(
      message,
    );
  const failure_kind = denied
    ? "approval_denied"
    : (input.failure_kind ?? "command_failed");
  const tool_or_component = input.command
    ? (commandTool(input.command) ?? input.tool_or_component ?? null)
    : (input.tool_or_component ?? null);
  const errno = message.match(
    /\b(?:EPERM|EACCES|ENOENT|ECONNREFUSED|ENOSPC|EEXIST|EBUSY|ETIMEDOUT|SQLITE_[A-Z_]+|TS\d+)\b/,
  )?.[0];
  const http =
    failure_kind === "api_error"
      ? message.match(/\b(?:403|429|5\d\d)\b/)?.[0]
      : (message.match(/HTTP[/ ]\d(?:\.\d)?\s+(403|429|5\d\d)\b/i)?.[1] ??
        message.match(
          /\bstatus(?:Code)?["']?\s*[:=]\s*(403|429|5\d\d)\b/i,
        )?.[1] ??
        message.match(
          /\b(403|429|5\d\d)\s+(?:Forbidden|Too Many Requests|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b/i,
        )?.[1]);
  const error_code = input.error_code ?? errno ?? http ?? null;
  const exit_code = input.exit_code ?? null;
  let classification = "unknown";
  if (failure_kind === "approval_denied") classification = "approval_denied";
  else if (
    failure_kind === "turn_aborted" ||
    [130, 143].includes(exit_code!) ||
    /SIGTERM|REPL[\s\S]*(?:미실행|not executed)|(?:not executed|미실행)[\s\S]*REPL/i.test(
      message,
    )
  )
    classification = "cancelled";
  else if (
    exit_code === 1 &&
    ((["rg", "grep", "egrep", "fgrep", "test", "["].includes(
      tool_or_component ?? "",
    ) &&
      !errorPattern.test(message)) ||
      (tool_or_component === "git:diff" &&
        /--exit-code/.test(
          Array.isArray(input.command)
            ? input.command.join(" ")
            : (input.command ?? ""),
        )))
  )
    classification = "expected_or_noise";
  else if (
    /^(?:vitest|jest|pytest|tsc|eslint|npm:(?:test|typecheck|lint|check))\b/.test(
      tool_or_component ?? "",
    ) ||
    /QUERY_TIMEOUT|TransformError|REPL.*Buffer/i.test(message)
  )
    classification = "test_or_validation";
  else if (
    [
      "api_error",
      "mcp_error",
      "process_crash",
      "workflow_failed",
      "workflow_blocked",
    ].includes(failure_kind) ||
    /^(?:EPERM|EACCES|ENOENT|ECONNREFUSED|ENOSPC|EEXIST|EBUSY|ETIMEDOUT|SQLITE_|403|429|5\d\d)/.test(
      error_code ?? "",
    )
  )
    classification = "operational";
  const normalized_template = truncateCodePoints(
    short_message
      .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi, "<UUID>")
      .replace(
        /\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?/g,
        "<TS>",
      )
      .replace(/\b[a-f\d]{8,}\b/gi, "<HEX>")
      .replace(/:\d+(?::\d+)?(?=\D|$)/g, ":<LINE>")
      .replace(/\b\d{5,}\b/g, "<NUM>")
      .replace(/\.tmp-[A-Za-z0-9_-]+/g, ".tmp-<ID>")
      .replace(/\/worktrees\/[^/\s]+/g, "/worktrees/<WT>"),
    256,
  ).text;
  return {
    failure_kind,
    classification,
    tool_or_component,
    exit_code,
    error_code,
    short_message,
    normalized_template,
    recurrence_key: hash([
      failure_kind,
      tool_or_component ?? "",
      error_code ?? "",
      exit_code ?? "",
      normalized_template,
    ]),
  };
}
const repoCache = new Map<string, string | null>();
export function repoKey(
  cwd?: string | null,
  repositoryUrl?: string | null,
): string | null {
  if (repositoryUrl)
    return (
      redact(
        repositoryUrl
          .split(/[?#]/)[0]
          .replace(/\/$/, "")
          .split(/[/:]/)
          .at(-1)
          ?.replace(/\.git$/, "") ?? "",
      ) || null
    );
  if (!cwd) return null;
  if (repoCache.has(cwd)) return repoCache.get(cwd)!;
  let result: string | null = null;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    const git = path.join(dir, ".git");
    if (fs.existsSync(git)) {
      if (fs.statSync(git).isFile()) {
        const target = fs
          .readFileSync(git, "utf8")
          .match(/^gitdir:\s*(.+)/)?.[1];
        const original =
          target &&
          path.resolve(dir, target).match(/^(.*)\/\.git\/worktrees\//)?.[1];
        result = path.basename(original || dir);
      } else result = path.basename(dir);
      break;
    }
    if (path.dirname(dir) === dir) break;
  }
  if (!result) {
    const m = cwd.match(/^(.*)\/worktrees\/([^/]+)/);
    if (m) {
      const names = fs.existsSync(m[1])
        ? fs
            .readdirSync(m[1], { withFileTypes: true })
            .filter(
              (d) =>
                d.isDirectory() &&
                (m[2] === d.name || m[2].startsWith(d.name + "-")),
            )
            .map((d) => d.name)
            .sort((a, b) => b.length - a.length)
        : [];
      result = names[0] ?? m[2].split("-").slice(0, 2).join("-");
    }
  }
  result = result ? redact(result) : null;
  repoCache.set(cwd, result);
  return result;
}
export const dateKst = (utc: string | null) =>
  utc
    ? new Date(new Date(utc).getTime() + 9 * 3600e3).toISOString().slice(0, 10)
    : null;
export function textContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((v) => textContent(v)).join("\n");
  if (value && typeof value === "object") {
    const v = value as Row;
    return textContent(
      v.text ?? v.content ?? v.message ?? v.output ?? v.error ?? "",
    );
  }
  return "";
}
