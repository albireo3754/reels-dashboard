// The lists and tables in the documents that repeat what the records say. Each stands between two comments,
// `<!-- cli:groups -->` and `<!-- /cli -->`, and is written by `npm run cli:docs`, never by hand.
// tests/unit/cli-docs.test.ts fails when a document is behind. The CLI itself never imports this file.
import type { ErrorKind } from "../../shared/lib/error-kind";
import { errorCodes, type ToolName } from "../tools";
import { agentGuidePath, agentTopics } from "./agent-guide";
import { builtins, offlineCommands } from "./builtins";
import { exitCodeMeanings, exitCodes, localRules, ruleOf } from "./outcome";
import { toolCliOption, toolFlags, toolNames, toolSlug } from "./tool-command";
import { toolGroupGuide, toolGroupIds, toolGroups } from "./tool-groups";

const code = (word: string) => `\`${word}\``;
const list = (words: readonly string[]) => words.map(code).join(", ");
const row = (cells: readonly string[]) => `| ${cells.map((cell) => cell.replaceAll("|", "\\|")).join(" | ")} |`;
/** On lines of its own, because Markdown ends a comment block with its line. */
const table = (head: readonly string[], rows: readonly (readonly string[])[]) =>
  `\n${[row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n")}\n`;

/** Every command, and one row for all tools. */
function commandTable() {
  const needs = { false: "no", partial: "partly", true: "yes" };
  return table(
    ["Command", "Needs the app", "Purpose"],
    [
      [code("reels <tool> [options]"), "yes", `Any tool by its slug: ${code("reels_get_project")} is ${code("reels get-project")}.`],
      ...builtins.flatMap(({ usage, summary, needsApp }) =>
        usage && summary && needsApp !== undefined ? [[code(usage), needs[`${needsApp}`], summary]] : [],
      ),
    ],
  );
}

const groupTable = () =>
  table(
    ["Group", "Tools for", "Guide"],
    toolGroupIds.map((id) => [code(id), toolGroups[id], code(`reels help agent ${toolGroupGuide[id]}`)]),
  );

const exitCodeTable = () =>
  table(
    ["Code", "Meaning"],
    Object.entries(exitCodes).map(([name, number]) => [String(number), exitCodeMeanings[name as keyof typeof exitCodes]]),
  );

/** What a kind means, and the codes that `errorCodes` does not list one by one. */
const kinds: Record<ErrorKind, { says: string; more?: string }> = {
  invalid: { says: "The input has to change" },
  exists: { says: "The name is already taken, such as an output file" },
  not_found: { says: "Nothing has this id; `next` lists the ids that exist" },
  unavailable: { says: "A connection, a permission, free space or another precondition is missing" },
  stale: { says: "Someone wrote after you read", more: "`STALE_*`" },
  busy: { says: "Other work holds what the call needs", more: "`BUSY`, `*_BUSY`" },
  mismatch: { says: "Saved data does not fit together", more: "only `reels warehouse`" },
  timeout: { says: "The work was stopped at its time limit", more: "only `reels warehouse`" },
  local_io: { says: "A local file or program failed", more: "only `reels warehouse`" },
  uncertain: { says: "The answer was lost, so the work may have been done" },
};
function errorTable() {
  const known = Object.entries<ErrorKind>(errorCodes);
  return table(
    ["What happened", "Exit", "`retry`", "`writeOutcome` of a write", "Codes"],
    [
      ...Object.entries(kinds).map(([name, { says, more }]) => {
        const kind = name as ErrorKind;
        const [write, read] = [ruleOf(kind), ruleOf(kind, true)];
        const codes = known.flatMap(([word, itsKind]) => (itsKind === kind ? [word] : []));
        return [
          says,
          String(write.exitCode),
          code(write.retry) + (read.retry === write.retry ? "" : `, a read ${code(read.retry)}`),
          code(write.writeOutcome),
          [...(more ? [more] : []), ...(codes.length ? [list(codes)] : [])].join(", "),
        ];
      }),
      ["Not classified", String(exitCodes.toolError), "`inspect_first`, a read `no`", "`unknown`", "any other code, or `TOOL_ERROR` for an error without one"],
    ],
  );
}

/** Codes with one meaning share a row. */
function localErrorTable() {
  const rows = new Map<string, string[]>();
  for (const [word, { exitCode, retry, writeOutcome }] of Object.entries(localRules)) {
    const key = JSON.stringify([String(exitCode), code(retry), code(writeOutcome)]);
    rows.set(key, [...(rows.get(key) ?? []), word]);
  }
  return table(
    ["Codes of the CLI itself", "Exit", "`retry`", "`writeOutcome` of a write"],
    [...rows].map(([key, words]) => [list(words), ...(JSON.parse(key) as string[])]).sort(([, a], [, b]) => Number(a) - Number(b)),
  );
}

/** The tools a sentence or a table cell is about. */
const toolList = (included: (name: ToolName) => unknown) => () => list(toolNames.filter(included).map(toolSlug));

const parts = {
  commands: commandTable,
  positional: toolList((name) => toolFlags(name).some(({ positional }) => positional)),
  wait: toolList((name) => toolCliOption(name).wait),
  images: toolList((name) => toolCliOption(name).imageField),
  offline: () => list(offlineCommands),
  groups: () => list(toolGroupIds),
  "group-table": groupTable,
  topics: () => list(agentTopics().map(({ id }) => id)),
  "exit-codes": exitCodeTable,
  errors: errorTable,
  "cli-errors": localErrorTable,
};
type Part = keyof typeof parts;

/** Each document with the parts it has to hold, from the repository root. */
export const documents: Readonly<Record<string, readonly Part[]>> = {
  [agentGuidePath]: ["offline", "groups"],
  "docs/cli-usage.md": [
    "commands",
    "topics",
    "group-table",
    "positional",
    "wait",
    "images",
    "exit-codes",
    "errors",
    "cli-errors",
  ],
  "docs/agent-workflow.md": ["groups", "offline", "topics"],
  "docs/agent-roles.md": ["topics"],
  "docs/agent-interface.md": ["groups"],
  "README.md": ["groups", "offline", "topics"],
};

const marked = /<!-- cli:([a-z-]+) -->[\s\S]*?<!-- \/cli -->/g;
/** The document with its parts written anew. */
export function withParts(file: string, text: string) {
  const found: string[] = [];
  const filled = text.replace(marked, (_, name: string) => {
    found.push(name);
    if (!Object.hasOwn(parts, name)) throw new Error(`${file}: no part is called ${name}. Parts: ${Object.keys(parts).join(", ")}.`);
    return `<!-- cli:${name} -->${parts[name as Part]()}<!-- /cli -->`;
  });
  const missing = documents[file].filter((name) => !found.includes(name));
  if (missing.length) throw new Error(`${file}: put ${missing.map((name) => `<!-- cli:${name} --><!-- /cli -->`).join(", ")} where the list belongs.`);
  return filled;
}
