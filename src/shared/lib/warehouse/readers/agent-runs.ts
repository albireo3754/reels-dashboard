import fs from "node:fs";
import path from "node:path";
import {
  basicRun,
  decisionRecord,
  runKey,
  type KnownRun,
} from "../agent-records";
import { dateKst } from "../agent-normalize";
import { redact, safeText } from "../redact";
import type { Row } from "../types";
const excluded = new Set([
  ".git",
  ".claude",
  ".agents",
  ".codex",
  "node_modules",
  ".obsidian",
  ".trash",
  "attachments",
  "assets",
  "media",
  ".venv",
  "venv",
  "before",
  "archive",
  "archived",
  "tmp-compare",
  "worktrees",
  "bundle-review-runs",
]);
/** Split Markdown pipes while retaining escaped and inline-code pipes. */
export function tableCells(line: string) {
  const cells: string[] = [];
  let value = "",
    fence = 0;
  const text = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\" && text[i + 1] === "|") {
      value += "|";
      i++;
      continue;
    }
    if (text[i] === "`") {
      let n = 1;
      while (text[i + n] === "`") n++;
      if (!fence) fence = n;
      else if (fence === n) fence = 0;
      value += "`".repeat(n);
      i += n - 1;
      continue;
    }
    if (text[i] === "|" && !fence) {
      cells.push(value.trim());
      value = "";
    } else value += text[i];
  }
  cells.push(value.trim());
  return cells;
}
function outsideFences(text: string) {
  let fence: string | null = null;
  return text.split(/\r?\n/).map((line) => {
    const m = line.match(/^\s*(`{3,}|~{3,})/);
    if (m) {
      if (!fence) fence = m[1];
      else if (m[1][0] === fence[0] && m[1].length >= fence.length)
        fence = null;
      return "";
    }
    return fence ? "" : line;
  });
}
function evidence(text: string, file: string) {
  const refs =
    text.match(
      /https?:\/\/[^\s`<>\])]+|(?:~\/|\/|\.{0,2}\/)?[\w가-힣./-]+\.(?:md|jsonl?|ts|log)(?:#[\w-]+)?/g,
    ) ?? [];
  return [
    ...new Set(
      refs.map((ref) =>
        /^https?:/.test(ref)
          ? ref.split(/[?#]/)[0]
          : redact(
              ref.startsWith("~/")
                ? ref
                : path.resolve(path.dirname(file), ref),
            ),
      ),
    ),
  ];
}
export function parseDecisions(
  text: string,
  key: string,
  file: string,
  date: string | null = null,
  warnings: string[] = [],
) {
  const lines = outsideFences(text),
    found = new Map<string, Row>();
  let sequence = 0;
  const label = (num: string) => (/^[A-Z]/.test(num) ? num : `D${num}`);
  const base = (num: string | null, kind: string, locator: string) => ({
    decision_id: `${key}#${num ? label(num) : "row" + ++sequence}`,
    run_key: key,
    decision_num: num,
    source_kind: kind,
    issue: "",
    source_file: file,
    source_locator: locator,
    decided_at: date,
    decided_date_kst: dateKst(date),
    date_basis: date ? "path_estimated" : "unknown",
  });
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].includes("|")) continue;
    const headers = tableCells(lines[i]).map((h) =>
        h.replace(/[*`]/g, "").trim(),
      ),
      separator = tableCells(lines[i + 1]);
    if (
      separator.length !== headers.length ||
      !separator.every((c) => /^:?-{3,}:?$/.test(c))
    )
      continue;
    if (!headers.some((h) => ["쟁점", "결정", "지적", "요청"].includes(h)))
      continue;
    for (i += 2; i < lines.length; i++) {
      if (
        !lines[i].trim() &&
        lines[i + 1]?.includes("|") &&
        tableCells(lines[i + 1]).length === headers.length
      )
        i++;
      if (!lines[i]?.includes("|")) break;
      if (
        lines[i + 1]?.includes("|") &&
        tableCells(lines[i + 1]).every((c) => /^:?-{3,}:?$/.test(c))
      )
        break;
      const cells = tableCells(lines[i]);
      if (cells.length !== headers.length) continue;
      const get = (names: string[]) =>
        cells[headers.findIndex((h) => names.includes(h))] ?? null;
      const token = get(["#", "번호"])
        ?.replace(/[*`]/g, "")
        .trim()
        .match(/^([a-z]?)(\d+[a-z]?)\b/i);
      const prefix = token?.[1].toUpperCase() ?? "";
      const num = token
        ? (prefix === "D" ? "" : prefix) + token[2].toLowerCase()
        : null;
      const opinions = headers.flatMap((h, j) =>
        /^(?:Fable|Astra|Argon|Claude)|^(?:의견|각 의견)$/i.test(h) && cells[j]
          ? [{ who: h.replace(/\s*의견.*/, ""), text: cells[j] }]
          : [],
      );
      const issue = get(["쟁점", "지적", "요청", "결정"]) ?? "";
      const choice = get(["선택", "반영", "판단", "방식"]) ?? get(["결정"]);
      const rationale =
        headers
          .flatMap((h, j) =>
            [
              "근거",
              "근거 파일",
              "이유",
              "출처",
              "대조 근거",
              "직접 대조",
            ].includes(h)
              ? [cells[j]]
              : [],
          )
          .join("\n") || null;
      const r = base(
        num,
        "markdown_table",
        num ? `#${label(num)}` : `L${i + 1}`,
      );
      if (found.has(r.decision_id)) {
        warnings.push("decision_id_collision");
        do {
          r.decision_id = `${key}#row${++sequence}`;
        } while (found.has(r.decision_id));
        r.source_locator = `L${i + 1}`;
      }
      found.set(r.decision_id, {
        ...r,
        issue,
        choice,
        rationale,
        rollback_plan: get(["되돌리는 법"]),
        opinions_json: JSON.stringify(opinions),
        evidence_refs_json: JSON.stringify(evidence(rationale ?? "", file)),
        authority:
          opinions.length >= 2
            ? "cross_review"
            : cells.some((c) => /^운영(?:\s|$)/.test(c))
              ? "orchestrator_ops"
              : "unknown",
      });
    }
    i--;
  }
  const sections = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^##\s+D(\d+[a-z]?)(?:\s+|$)(.*)/i);
    if (!m) continue;
    const begin = i;
    let body = "";
    while (i + 1 < lines.length && !/^##\s/.test(lines[i + 1]))
      body += lines[++i] + "\n";
    const num = m[1].toLowerCase();
    const r = base(num, "markdown_section", `#D${num}`);
    if (sections.has(num)) {
      warnings.push("decision_id_collision");
      do {
        r.decision_id = `${key}#row${++sequence}`;
      } while (found.has(r.decision_id));
      r.source_locator = `L${begin + 1}`;
    }
    sections.add(num);
    const old = found.get(r.decision_id);
    const field = (name: string) =>
      body.match(
        new RegExp(
          `(?:^|\\n)\\s*(?:[-*]\\s*)?(?:\\*\\*)?(?:${name})(?:\\*\\*)?\\s*[:：]\\s*(.+)`,
        ),
      )?.[1] ?? null;
    const section = {
      ...r,
      issue: m[2] || `D${m[1]}`,
      choice: field("선택|결정"),
      rationale: field("근거|이유") ?? body.trim(),
      rollback_plan: field("되돌리는 법"),
      evidence_refs_json: JSON.stringify(evidence(body, file)),
    };
    found.set(
      r.decision_id,
      old
        ? {
            ...section,
            ...old,
            choice: old.choice ?? section.choice,
            rationale: [old.rationale, section.rationale]
              .filter(Boolean)
              .join("\n"),
            rollback_plan: old.rollback_plan ?? section.rollback_plan,
            evidence_refs_json: JSON.stringify([
              ...new Set([
                ...JSON.parse(old.evidence_refs_json),
                ...evidence(body, file),
              ]),
            ]),
          }
        : section,
    );
    if (i < begin) break;
  }
  return [...found.values()].map(decisionRecord);
}
export function parseQuestions(
  text: string,
  key: string,
  file: string,
  date: string | null = null,
) {
  const lines = outsideFences(text),
    questions = new Map<string, Row>();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^##\s+(답\s+)?Q(\d+)\s*(.*)/);
    if (!m || (!m[1] && !m[3])) continue;
    let body = "";
    while (i + 1 < lines.length && !/^##\s/.test(lines[i + 1]))
      body += lines[++i] + "\n";
    const id = `${key}#Q${m[2]}`,
      old = questions.get(id),
      answer = Boolean(m[1]);
    questions.set(id, {
      decision_id: id,
      run_key: key,
      decision_num: m[2],
      source_kind: "ask_user",
      authority: "human",
      status: answer || old?.status === "decided" ? "decided" : "waiting_user",
      issue: answer ? (old?.issue ?? m[3] ?? `Q${m[2]}`) : m[3],
      choice: answer
        ? [m[3], body.trim()].filter(Boolean).join("\n") || null
        : (old?.choice ??
          body.match(/(?:진행한 기본값|기본값)\s*[:：]\s*(.+)/)?.[1] ??
          null),
      source_file: file,
      source_locator: `#Q${m[2]}`,
      decided_at: date,
      decided_date_kst: dateKst(date),
      date_basis: date ? "path_estimated" : "unknown",
    });
  }
  return [...questions.values()].map(decisionRecord);
}
export function readAgentRuns(roots: string[]) {
  const agentRuns: Row[] = [],
    decisions: Row[] = [],
    known: KnownRun[] = [],
    warnings: string[] = [],
    seen = new Set<string>();
  const visit = (dir: string, depth: number) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const entries = fs.readdirSync(dir, { withFileTypes: true }),
      files = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    if (
      ["BRIEF.md", "decisions.md", "STATUS.md", "ask-user.md"].filter((n) =>
        files.has(n),
      ).length >= 2
    ) {
      const read = (n: string) =>
        files.has(n) ? fs.readFileSync(path.join(dir, n), "utf8") : "";
      const key = runKey(dir),
        status = read("STATUS.md"),
        brief = read("BRIEF.md"),
        date = path.basename(dir).match(/^\d{4}-\d\d-\d\d/)?.[0];
      const started =
        date && Number.isFinite(Date.parse(date))
          ? new Date(date + "T00:00:00+09:00").toISOString()
          : null;
      const questions = parseQuestions(
        read("ask-user.md"),
        key,
        path.join(dir, "ask-user.md"),
        started,
      );
      const final = /^##\s+최종 보고/m.test(status),
        title = brief.match(/^#\s+(.+)/m)?.[1] ?? path.basename(dir);
      const review = path.join(dir, "reviews");
      agentRuns.push(
        basicRun(
          key,
          "herdr_run",
          title,
          path.join(dir, files.has("BRIEF.md") ? "BRIEF.md" : "STATUS.md"),
          {
            goal:
              safeText(
                brief
                  .match(
                    /^##\s+(?:목표|Goal)[^\n]*\n([\s\S]*?)(?=\n##\s|$)/im,
                  )?.[1]
                  ?.trim() ?? "",
              ).text || null,
            status: final ? "completed" : "in_progress",
            has_final_report: +final,
            open_questions_count: questions.filter(
              (q) => q.status === "waiting_user",
            ).length,
            answered_questions_count: questions.filter(
              (q) => q.status === "decided",
            ).length,
            review_file_count: fs.existsSync(review)
              ? fs
                  .readdirSync(review, { withFileTypes: true })
                  .filter((e) => e.isFile() && e.name.endsWith(".md")).length
              : 0,
            started_at: started,
            date_basis: started ? "path_estimated" : "unknown",
            workspace_path: redact(dir),
            pr_url:
              redact(
                (status + "\n" + brief).match(
                  /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/,
                )?.[0] ?? "",
              ) || null,
          },
        ),
      );
      known.push({ directory: dir, run_key: key });
      decisions.push(
        ...parseDecisions(
          read("decisions.md"),
          key,
          path.join(dir, "decisions.md"),
          started,
          warnings,
        ),
        ...questions,
      );
    }
    if (depth > 0)
      for (const e of entries)
        if (e.isDirectory() && !excluded.has(e.name))
          visit(path.join(dir, e.name), depth - 1);
  };
  for (const root of roots) visit(path.resolve(root), 16);
  return { agentRuns, decisions, known, warnings };
}
