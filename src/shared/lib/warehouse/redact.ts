import os from "node:os";
function defaultUsername(): string {
  try {
    return os.userInfo().username;
  } catch {
    return process.env.USER ?? process.env.LOGNAME ?? "";
  }
}
const currentUsername = defaultUsername();
const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Redact before truncation, normalization, hashing or durable writes. */
export function redact(
  value: string,
  automatic = false,
  username = currentUsername,
): string {
  let text = value
    .replace(
      /-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g,
      "[REDACTED_PEM]",
    )
    .replace(
      /https:\/\/(?:hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks)\/\S+/gi,
      "[REDACTED_WEBHOOK]",
    )
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED_SECRET]")
    .replace(
      /sk-(?:ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|npm_[A-Za-z0-9]{20,}|xox[baprs]-[0-9A-Za-z-]{10,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
      "[REDACTED_SECRET]",
    )
    .replace(/:\/\/[^/\s:@]+:[^/\s@]+@/g, "://[REDACTED]@")
    .replace(
      /([?&](?:token|key|secret|sig|auth|access_token|password)=)[^&#\s]*/gi,
      "$1[REDACTED_SECRET]",
    )
    .replace(
      /\b(api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|passwd|sessionid|cookie)\s*[:=]\s*["']?[^\s"'&;,]{6,}/gi,
      "$1=[REDACTED_SECRET]",
    )
    .replace(
      /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
      (email, offset, source) =>
        /^(?:noreply@)|@users\.noreply\.github\.com$/i.test(email) ||
        (email.startsWith("git@") && source[offset + email.length] === ":")
          ? email
          : "[REDACTED_EMAIL]",
    )
    .replace(/\b01[016789]-\d{3,4}-\d{4}\b/g, "[REDACTED_PHONE]")
    .replace(/\/(?:Users|home)\/[^/\s"'<>:]+/g, "~")
    .replace(/%2F(?:Users|home)%2F[^%\s]+/gi, "~")
    .replace(/-(?:Users|home)-[^/\s"'<>-]+(?=-|\/|$)/g, "-~");
  // Restrict account masking to owner columns and exact path segments: never
  // replace ordinary words or public handles in prose. Username is injectable
  // so tests use synthetic accounts rather than the machine's identity.
  if (username.length >= 3) {
    const user = escapeRegex(username);
    text = text.replace(new RegExp(`(?<=\\.)${user}(?=\\.)`, "g"), "<user>");
    text = text
      .replace(
        new RegExp(`(^|[\\s:])${user}(?=\\s+(?:staff|wheel|admin)\\b)`, "g"),
        "$1<user>",
      )
      .replace(new RegExp(`(/)${user}(?=/|[\\s\"'<>:]|$)`, "g"), "$1<user>");
  }
  if (automatic)
    text = text.replace(/[A-Za-z0-9_-]{24,}/g, (token) => {
      if (/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(token))
        return token;
      return /^[a-f\d]{32,}$/i.test(token) ||
        (/[a-z]/.test(token) && /[A-Z]/.test(token) && /\d/.test(token))
        ? "[REDACTED_TOKEN]"
        : token;
    });
  return text;
}
export function truncateCodePoints(text: string, max: number) {
  const points = [...text];
  return {
    text: points.slice(0, max).join(""),
    truncated: points.length > max,
  };
}
export const safeText = (text: unknown, max = 2000) =>
  truncateCodePoints(redact(String(text ?? "")), max);
