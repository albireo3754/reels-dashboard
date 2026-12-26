import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import {
  agentGuide,
  agentGuidePath,
  agentTopics,
  agentTopicsPath,
} from "../../src/agent/cli/agent-guide";
import { builtinFor } from "../../src/agent/cli/builtins";
import { builtinCommands, builtins } from "../../src/agent/cli/run";
import {
  reservedOptions,
  resolveTool,
  toolFlags,
} from "../../src/agent/cli/tool-command";
import { toolDefinitions, type ToolName, type ToolRecord } from "../../src/agent/tools";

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
        const flags = new Set([...toolFlags(tool).flatMap(({ flag, off }) => (off ? [flag, off] : [flag])), ...reserved]);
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
  const { toolGroupIds } = await import("../../src/agent/cli/tool-groups");
  const discover = agentGuide().guide.split("## Discover")[1].split("\n## ")[0];
  const sentence = /The groups are (.+)\./.exec(discover)?.[1] ?? "";
  assert.deepEqual([...sentence.matchAll(/`([a-z]+)`/g)].map(([, id]) => id), toolGroupIds);
});

const words = (text: string | undefined) => [...(text ?? "").matchAll(/`(?:reels )?([a-z][a-z-]*)`/g)].map(([, word]) => word);
/** The one passage of a document that lists something, so a list that moved fails here instead of passing unread. */
async function passage(file: string, pattern: RegExp) {
  const found = pattern.exec(await readFile(file, "utf8"))?.[1];
  assert.ok(found, `${file}: ${pattern}`);
  return found;
}

test("every list of the commands that work without the app has all of them", async () => {
  // status and doctor are listed as the checks they are, and workflow needs the server the app runs.
  const offline = builtins
    .flatMap(({ name, summary, needsApp }) => (summary && needsApp !== true && !["status", "doctor"].includes(name) ? [name] : []))
    .sort();
  const top = builtins.find(({ name }) => name === "--help")?.help ?? "";
  const firstScreen = (/^No app: +reels (.+?) +\(/m.exec(top)?.[1] ?? "").split(" | ");
  assert.deepEqual(firstScreen.sort(), offline, "reels --help");
  for (const [file, pattern] of [
    [agentGuidePath, /^Commands that work without the app: (.+?)\. /m],
    ["README.md", /\*\*Commands that work with the app closed\*\*: (.+?)\. /],
    ["docs/agent-workflow.md", /\*\*앱 없이 되는 명령\*\*: (.+?)\. /],
  ] as const)
    assert.deepEqual(words(await passage(file, pattern)).sort(), offline, file);
  const docs = await readFile("docs/cli-usage.md", "utf8");
  const rows = docs.split("\n").filter((line) => line.startsWith("| `reels "));
  for (const word of offline)
    assert.ok(
      rows.some((row) => row.startsWith(`| \`reels ${word}`) && row.includes("` | no | ")),
      `${word} is a no-app command in the cli-usage.md command table`,
    );
});

test("every list of agent topics has all of them, and a role reads only topics that exist", async () => {
  const ids = agentTopics().map(({ id }) => id).sort();
  for (const [file, pattern] of [
    ["README.md", /`reels help agent <topic>` covers (.+?)\. /],
    ["docs/agent-workflow.md", /주제는 (.+?)\. /],
    ["docs/agent-roles.md", /one job's guide\. Topics: (.+?)\.$/m],
    ["docs/cli-usage.md", /The topics are (.+?)\. /],
  ] as const)
    assert.deepEqual(words(await passage(file, pattern)).sort(), ids, file);
  const roles = await passage("docs/agent-roles.md", /^## Topics by role\n([\s\S]+?)\n## /m);
  for (const row of roles.split("\n").filter((line) => line.startsWith("| ") && line.includes("`")))
    for (const word of words(row.split(" | ")[1])) assert.ok(ids.includes(word), `docs/agent-roles.md: ${word}`);
});

test("the other documents list every tool group, CLI-only tool and warehouse command", async () => {
  const { toolGroupIds } = await import("../../src/agent/cli/tool-groups");
  for (const [file, pattern] of [
    ["README.md", /domain groups \((.+?)\)/],
    ["docs/agent-workflow.md", /13개 그룹은 (.+?)다\. /],
    ["docs/agent-interface.md", /by domain group \((.+?)\)/],
  ] as const)
    assert.deepEqual(words(await passage(file, pattern)), toolGroupIds, file);
  const cliOnly = Object.entries<ToolRecord>(toolDefinitions).flatMap(([name, tool]) => (tool.cliOnly ? [name] : []));
  const named = await passage("docs/agent-interface.md", /\(plus the CLI-only (.+?)\)/);
  assert.deepEqual([...named.matchAll(/`(reels_[a-z_]+)`/g)].map(([, name]) => name).sort(), cliOnly.sort());
  const commands = /<(.+?)>/.exec(builtinFor("warehouse")!.usage!)?.[1].split("|");
  const usage = await readFile("docs/cli-usage.md", "utf8");
  const listed = [...usage.matchAll(/reels warehouse <(.+?)>/g)].map(([, list]) => list.replaceAll("\\", "").split("|"));
  assert.ok(listed.length > 0);
  for (const list of listed) assert.deepEqual(list, commands);
  assert.deepEqual((await passage("docs/agent-workflow.md", /`reels warehouse ([a-z|-]+)`/)).split("|").sort(), [...commands!].sort());
});
