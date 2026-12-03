// Reading and validating the result.json an agent leaves, and turning it into the
// final message the site shows.
import { constants as fsc } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import {
  MASKED_LINE,
  QUESTION_MAX,
  RESULT_MAX_BYTES,
  SUMMARY_MAX,
  type FinalStatus,
} from "./shared";
import type { Final } from "./ledger";

const SUSPICIOUS: RegExp[] = [
  /[\p{Cc}\p{Cf}\u2028\u2029]/u,
  /(?:^|[\s"'\x60(\[<=:,])\/[^\s/]+/,
  /~[\\/]/,
  /\bfile:/i,
  /\b[A-Za-z]:[\\/]/,
  /\\\\[^\s\\]+/,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/,
  /\bgithub_pat_/,
  /\bxox[abprs]-/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /-----BEGIN [A-Z ]*KEY-----/,
  /\b(?:bearer|authorization|token|secret|password|passwd|api[_-]?key)\b\s*[:=]/i,
  /[A-Za-z0-9+/_-]{32,}/,
];

export const isSuspicious = (line: string) =>
  SUSPICIOUS.some((p) => p.test(line));

export interface AgentResult {
  status: FinalStatus;
  summaryLines: string[];
  question?: string;
  verification: "passed" | "failed" | "not_run";
}

const RESULT_KEYS = new Set([
  "schemaVersion",
  "instructionId",
  "attemptId",
  "status",
  "summaryLines",
  "question",
  "verification",
]);

export function validateResult(
  value: unknown,
  expect: { id: string; attemptId: string },
): AgentResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => !RESULT_KEYS.has(k))) return null;
  if (
    v.schemaVersion !== 1 ||
    v.instructionId !== expect.id ||
    v.attemptId !== expect.attemptId
  )
    return null;
  if (v.status !== "done" && v.status !== "needs_user" && v.status !== "failed")
    return null;
  if (
    v.verification !== "passed" &&
    v.verification !== "failed" &&
    v.verification !== "not_run"
  )
    return null;
  const lines = v.summaryLines;
  if (
    !Array.isArray(lines) ||
    lines.length < 1 ||
    lines.length > 10 ||
    lines.some((l) => typeof l !== "string" || !l.trim() || [...l].length > 200)
  )
    return null;
  if (v.status === "needs_user") {
    if (
      typeof v.question !== "string" ||
      !v.question.trim() ||
      [...v.question].length > QUESTION_MAX
    )
      return null;
  } else if ("question" in v) return null;
  return {
    status: v.status,
    summaryLines: lines as string[],
    verification: v.verification,
    ...(v.status === "needs_user" ? { question: v.question as string } : {}),
  };
}

type ReadResult =
  | { kind: "missing" }
  | { kind: "invalid" }
  | { kind: "valid"; value: AgentResult };

/** The instruction folder is a real folder at the expected place (not a link). */
async function folderIntact(ledgerDir: string, dir: string, id: string) {
  const st = await lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) return false;
  return (await realpath(dir)) === path.join(await realpath(ledgerDir), id);
}

/** Reads result.json without following links: the instruction folder must be the
 * real folder under the ledger, and the file a regular file of at most 16 KiB. */
export async function readResultFile(
  ledgerDir: string,
  id: string,
  attemptId: string,
  hooks: { beforeOpen?: () => Promise<void> } = {},
): Promise<ReadResult> {
  const dir = path.join(ledgerDir, id);
  const file = path.join(dir, "result.json");
  try {
    if (!(await folderIntact(ledgerDir, dir, id))) return { kind: "invalid" };
  } catch {
    return { kind: "invalid" };
  }
  await hooks.beforeOpen?.();
  let handle;
  try {
    handle = await open(file, fsc.O_RDONLY | fsc.O_NOFOLLOW | fsc.O_NONBLOCK);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT"
      ? { kind: "missing" }
      : { kind: "invalid" };
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > RESULT_MAX_BYTES) return { kind: "invalid" };
    // The folder may have been swapped between the check and open (the agent runs
    // as the same user): re-check it and require the opened file to be the one
    // now at the expected path.
    if (!(await folderIntact(ledgerDir, dir, id))) return { kind: "invalid" };
    const now = await lstat(file);
    if (!now.isFile() || now.dev !== st.dev || now.ino !== st.ino)
      return { kind: "invalid" };
    const buf = await handle.readFile();
    if (buf.length > RESULT_MAX_BYTES) return { kind: "invalid" };
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    const value = validateResult(JSON.parse(text), { id, attemptId });
    return value ? { kind: "valid", value } : { kind: "invalid" };
  } catch {
    return { kind: "invalid" };
  } finally {
    await handle.close();
  }
}

const SUSPICIOUS_QUESTION = (session: string) =>
  "Paseo 세션 " + session + "에서 질문을 확인해 주세요.";
const VERIFICATION: Record<AgentResult["verification"], string> = {
  passed: "검증: 통과",
  failed: "검증: 실패",
  not_run: "검증: 하지 않음",
};

/** The summary cap counts code points, not UTF-16 units, so a cut never leaves
 * half of an emoji (a lone surrogate the site refuses as invalid JSON). */
export function clampSummary(text: string): string {
  if (text.length <= SUMMARY_MAX) return text;
  return [...text].slice(0, SUMMARY_MAX).join("");
}

/** Masks lines that look like paths or secrets and appends the verification line. */
export function buildFinal(r: AgentResult, sessionName: string): Final {
  const lines = r.summaryLines
    .map((l) => (isSuspicious(l) ? MASKED_LINE : l.trim()))
    .slice(0, 9);
  lines.push(VERIFICATION[r.verification]);
  const question =
    r.status === "needs_user" && r.question
      ? isSuspicious(r.question)
        ? SUSPICIOUS_QUESTION(sessionName)
        : r.question.trim()
      : null;
  return {
    status: r.status,
    summary: clampSummary(lines.join("\n")),
    question,
    errorCode: r.status === "failed" ? "AGENT_FAILED" : null,
  };
}
