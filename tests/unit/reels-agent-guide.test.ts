import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import {
  agentGuide,
  agentGuidePath,
  agentTopics,
  agentTopicsPath,
} from "../../src/app/cli/agent-guide";
import { builtinCommands } from "../../src/app/cli/run";
import {
  reservedOptions,
  resolveTool,
  toolFlags,
} from "../../src/app/cli/tool-command";
import type { ToolName } from "../../src/features/agent-tools";

/** Every guide an agent can print: the core guide and each topic. */
const guides = () => [
  { file: agentGuidePath, text: agentGuide().guide },
  ...agentTopics().map(({ id, guide }) => ({ file: `${agentTopicsPath}/${id}.md`, text: guide })),
];

/** Inline code spans and the lines of fenced blocks: the places a guide writes a command. */
function commandSegments(markdown: string): string[] {
  const segments: string[] = [];
  const fenced = /```[a-z]*\n([\s\S]*?)```/g;
  for (const [, body] of markdown.matchAll(fenced)) segments.push(...body.split("\n"));
  const prose = markdown.replace(fenced, "");
  for (const [, span] of prose.matchAll(/`([^`\n]+)`/g)) segments.push(span);
  return segments;
}

test("the topic files and the core guide's job table list the same topics", async () => {
  const files = (await readdir(agentTopicsPath)).filter((file) => file.endsWith(".md"));
  const ids = agentTopics().map(({ id }) => id);
  assert.deepEqual([...ids].sort(), files.map((file) => file.slice(0, -3)).sort());
  const table = agentGuide().guide.split("## Read the guide for your job")[1].split("\n## ")[0];
  const listed = [...table.matchAll(/\| `([a-z-]+)` \|$/gm)].map(([, id]) => id);
  assert.deepEqual([...listed].sort(), [...ids].sort());
});

test("every topic has a title and a one-line summary", () => {
  for (const topic of agentTopics()) {
    assert.match(topic.guide, /^# \S/, topic.id);
    assert.ok(topic.summary.length > 20 && topic.summary.length <= 240, `${topic.id}: ${topic.summary}`);
    assert.ok(!topic.summary.startsWith("#") && !topic.summary.startsWith("|"), topic.id);
  }
});

test("every reels command a guide writes exists, with flags the tool takes", () => {
  const reserved = Object.keys(reservedOptions).map((name) => `--${name}`);
  const problems: string[] = [];
  for (const { file, text } of guides())
    for (const segment of commandSegments(text))
      for (const match of segment.matchAll(/(?:^|[\s(|])reels ([a-z][a-z0-9-]*)((?:(?!\breels )[^|#])*)/g)) {
        const [, word, rest] = match;
        if (builtinCommands.includes(word)) continue;
        const tool = resolveTool(word) as ToolName | undefined;
        if (!tool) {
          problems.push(`${file}: unknown command reels ${word}`);
          continue;
        }
        const flags = new Set([...toolFlags(tool).map(({ flag }) => flag), ...reserved]);
        for (const [flag] of rest.matchAll(/--[a-z][a-z-]*/g))
          if (!flags.has(flag)) problems.push(`${file}: reels ${word} has no ${flag}`);
      }
  assert.deepEqual(problems, []);
});

test("the revision table names real tools and the revision flag each one takes", () => {
  const section = agentGuide().guide.split("## Revisions: read before every write")[1].split("\n## ")[0];
  const rows = section.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| Writes") && !line.startsWith("| ---"));
  assert.ok(rows.length >= 5);
  for (const row of rows) {
    const [writes, flag] = row.split(" | ");
    const expected = /`(--[a-z-]+)`/.exec(flag)?.[1];
    assert.ok(expected, row);
    for (const [, word] of writes.matchAll(/`([a-z][a-z0-9-]*)`/g)) {
      const tool = resolveTool(word) as ToolName | undefined;
      assert.ok(tool, `${word} is not a tool`);
      assert.ok(toolFlags(tool).some(({ flag: name }) => name === expected), `${word} takes no ${expected}`);
    }
  }
});

test("the core guide lists every tool group the CLI has", async () => {
  const { toolGroupIds } = await import("../../src/app/cli/tool-groups");
  const discover = agentGuide().guide.split("## Discover")[1].split("\n## ")[0];
  const sentence = /The groups are (.+)\./.exec(discover)?.[1] ?? "";
  assert.deepEqual([...sentence.matchAll(/`([a-z]+)`/g)].map(([, id]) => id), toolGroupIds);
});

test("the guide's no-app command list matches the commands that work without the app", async () => {
  const start = agentGuide().guide.split("## Start")[1].split("\n## ")[0];
  const line = /Commands that work without the app: (.+)\. Everything else/.exec(start)?.[1] ?? "";
  const listed = [...line.matchAll(/`([a-z-]+)`/g)].map(([, word]) => word);
  for (const word of listed) assert.ok(builtinCommands.includes(word), word);
  const docs = await readFile("docs/cli-usage.md", "utf8");
  const rows = docs.split("\n").filter((line) => line.startsWith("| `reels "));
  for (const word of listed)
    assert.ok(
      rows.some((row) => row.startsWith(`| \`reels ${word}`) && row.includes("` | no | ")),
      `${word} is a no-app command in the cli-usage.md command table`,
    );
});
