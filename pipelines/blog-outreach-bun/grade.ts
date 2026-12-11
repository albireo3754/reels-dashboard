/**
 * `grade <token>`: an optional API-credit grading of one ballot, in place of the agent's own grading.
 * It never votes: it prints one JSON line with the grades, or says why the agent should grade itself.
 * One provider and one request per ballot, with the app's official key. No balance check comes first:
 * the provider's answer decides. Off unless workflow-config.json has "gradeApi". Only the ballot's public post
 * cards are sent, never chat text or account settings.
 */
import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  creditAnswerJson,
  creditHeaders,
  creditProviders,
  creditRequestBody,
  creditReserveUsd,
  creditUsageUsd,
} from "../../src/shared/lib/credit-provider";
import { ApiCreditGuard } from "../../src/desktop/api-credit";
import { expandUser, profilePath } from "./db";
import { COLUMNS, type Deps, INSTRUCTION, parseIso, pendingDir } from "./workflow";

/** The same pinned models and list prices as the app's other paid paths (shared/lib/credit-provider). */
export const gradeProviders = creditProviders;
const HOUR = 3_600_000;
const TIMEOUT_MS = 30_000;

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["grades"],
  properties: {
    grades: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "food", "reels", "flag"],
        properties: { id: { type: "integer" }, food: { type: "integer" }, reels: { type: "integer" }, flag: { type: "string", enum: ["E", "H", "A"] } },
      },
    },
  },
} as const;

/** The vote argument ("54E 00H"), only when every post is graded exactly once within range. */
export function formatGrades(value: unknown, count: number): string | undefined {
  const list = (value as { grades?: unknown } | null)?.grades;
  if (!Array.isArray(list) || list.length !== count) return;
  const parts: string[] = new Array(count);
  for (const item of list) {
    const { id, food, reels, flag } = (item ?? {}) as Record<string, unknown>;
    const score = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 5;
    if (!Number.isInteger(id) || (id as number) < 1 || (id as number) > count || parts[(id as number) - 1] !== undefined) return;
    if (!score(food) || !score(reels) || (flag !== "E" && flag !== "H" && flag !== "A")) return;
    // 0점 글은 적격이 될 수 없다(vote와 같은 규칙).
    parts[(id as number) - 1] = `${food}${reels}${flag === "E" && food === 0 && reels === 0 ? "H" : flag}`;
  }
  return parts.join(" ");
}

export type GradeOptions = { fetch?: typeof fetch; timeoutMs?: number };

async function grade(token: string, deps: Deps, options: GradeOptions): Promise<{ grades: string } | { fallback: string }> {
  const provider = deps.env.REELS_OUTREACH_GRADE_API || deps.config.gradeApi;
  if (provider !== "openai" && provider !== "claude") return { fallback: "off" };
  if (!/^[0-9a-f]{24}$/.test(token)) return { fallback: "no-ballot" };
  const folder = pendingDir(deps);
  let posts: unknown;
  let slot: number;
  try {
    const sheet = JSON.parse(readFileSync(path.join(folder, `vote-${token}.json`), "utf8"));
    posts = sheet.posts;
    slot = parseIso(sheet.slot);
    if (!Array.isArray(posts) || !posts.length || posts.length !== sheet.pending.length) return { fallback: "no-ballot" };
  } catch {
    return { fallback: "no-ballot" };
  }
  if (!(slot <= deps.now() && deps.now() < slot + 2 * HOUR)) return { fallback: "expired" };

  // One paid request per ballot, even if the command is run again or twice at once.
  mkdirSync(folder, { recursive: true });
  for (const name of readdirSync(folder)) {
    if (!/^graded-[a-f0-9]{24}$/.test(name)) continue;
    try {
      if (deps.now() - statSync(path.join(folder, name)).mtimeMs > 24 * HOUR) unlinkSync(path.join(folder, name));
    } catch {
      // gone already
    }
  }
  try {
    writeFileSync(path.join(folder, `graded-${token}`), "", { flag: "wx", mode: 0o600 });
  } catch {
    return { fallback: "already-tried" };
  }

  const prices = gradeProviders[provider];
  const maxOutput = Math.min(4000, 200 + 40 * posts.length);
  const prompt = `${INSTRUCTION}\n점수를 인자 문자열 대신 grades 배열로 돌려준다(id는 첫 열의 번호, 모든 글을 한 번씩).\n자료(JSON): ${JSON.stringify({ columns: COLUMNS, posts })}`;
  const upperUsd = creditReserveUsd(prompt, maxOutput, prices);
  const root = expandUser(profilePath(deps.env), deps.env);
  const guard = new ApiCreditGuard(root, deps.env as NodeJS.ProcessEnv, () => deps.now());
  // This command checked its own switch above; the shared credit only needs the official key.
  const lease = await guard.reserveLease(provider, upperUsd, "blog-outreach").catch(() => undefined);
  if (!lease) return { fallback: "no-key" };

  let reason = "network";
  try {
    const response = await (options.fetch ?? fetch)(prices.endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      headers: creditHeaders(provider, lease.key),
      body: JSON.stringify(creditRequestBody(provider, {
        prompt, maxOutputTokens: maxOutput, schema, name: "grades", description: "Return the grades.",
      }, prices)),
    });
    reason = `http ${response.status}`;
    if (!response.ok) return { fallback: reason };
    reason = "bad-response";
    const data: any = await response.json();
    const actualUsd = creditUsageUsd(data?.usage, prices);
    // Billed whether or not the answer is usable.
    if (actualUsd !== undefined)
      await guard.settle(provider, lease.id, actualUsd).catch(() => false);
    const grades = formatGrades(creditAnswerJson(provider, data), posts.length);
    return grades ? { grades } : { fallback: reason };
  } catch {
    // Provider errors can carry credential-dependent text: only the short reason leaves.
    return { fallback: reason };
  }
}

/** Always exit 0 with one JSON line, so a failure here never stops the run: the agent grades instead. */
export async function gradeMain(token: string, deps: Deps, out: (text: string) => void, options: GradeOptions = {}) {
  const result = await grade(token, deps, options).catch(() => ({ fallback: "error" }));
  out(JSON.stringify("grades" in result ? { ok: true, grades: result.grades } : { ok: false, fallback: result.fallback }) + "\n");
  return 0;
}
