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
  toolNames,
  toolSlug,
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

/** Words of a guide that look like a command and are none: values, fields and names of other things. */
const otherWords = ["naver-clip", "photos-sync", "reels-dashboard-linear"];

test("a command written without reels, and an action of a command, exist with the flags beside them", async () => {
  const reserved = Object.keys(reservedOptions).map((name) => `--${name}`);
  const names = new Set([
    ...builtinCommands,
    ...agentTopics().map(({ id }) => id),
    ...builtins.flatMap(({ actions = [] }) => actions.map(({ name }) => name)),
    ...otherWords,
  ]);
  /** The options on the help page of a command, or of one of its actions. */
  const optionsOf = async (word: string, action?: string) => {
    const route = () => assert.fail("no routing");
    const { data } = await builtinFor(word)!.run([...(action ? [action] : []), "--help"], { route } as never);
    return new Set([...(data as { help: string }).help.matchAll(/--[a-z][a-z-]*/g)].map(([flag]) => flag));
  };
  const problems: string[] = [];
  let actions = 0;
  for (const { file, text } of guides())
    for (const segment of commandSegments(text)) {
      const [word, ...rest] = segment.trim().split(/\s+/);
      if (/^[a-z]+(-[a-z0-9]+)+$/.test(word) && !names.has(word)) {
        const tool = resolveTool(word) as ToolName | undefined;
        if (!tool) problems.push(`${file}: ${word} is no command`);
        else
          for (const [flag] of rest.join(" ").matchAll(/--[a-z][a-z-]*/g))
            if (![...reserved, ...toolFlags(tool).flatMap(({ flag, off }) => [flag, off])].includes(flag))
              problems.push(`${file}: ${word} has no ${flag}`);
      }
      for (const [, name, args] of segment.matchAll(/(?:^|[\s(|])reels ([a-z][a-z0-9-]*)((?:(?!\breels )[^|#])*)/g)) {
        const command = builtinFor(name);
        if (!command?.actions) continue;
        const [action] = args.trim().split(/\s+/);
        const known = command.completions!().includes(action);
        if (/^[a-z]/.test(action) && !known) problems.push(`${file}: reels ${name} has no ${action}`);
        const options = await optionsOf(name, known ? action : undefined);
        if (known) actions++;
        for (const [flag] of args.matchAll(/--[a-z][a-z-]*/g))
          if (flag !== "--help" && !options.has(flag)) problems.push(`${file}: reels ${name} ${action} has no ${flag}`);
      }
    }
  assert.deepEqual(problems, []);
  assert.ok(actions > 30);
  for (const word of otherWords) assert.ok(guides().some(({ text }) => text.includes(word)), `${word} is in no guide any more`);
});

test("every tool is named in a topic, and every command in a guide", () => {
  const missing = (words: string[], texts: string[]) =>
    words.filter((word) => !texts.some((text) => new RegExp(`(?<![a-z-])${word}(?![a-z-])`).test(text)));
  assert.deepEqual(missing(toolNames.map(toolSlug), agentTopics().map(({ guide }) => guide)), []);
  assert.deepEqual(missing([...builtinCommands], guides().map(({ text }) => text)), []);
});

test("a guide has no link that needs the repository", () => {
  const links = guides().flatMap(({ file, text }) => [...text.matchAll(/\]\((?!https?:)[^)]*\)/g)].map(([link]) => `${file}: ${link}`));
  assert.deepEqual(links, []);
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

const words = (text: string | undefined) => [...(text ?? "").matchAll(/`(?:reels )?([a-z][a-z-]*)`/g)].map(([, word]) => word);
/** The one passage of a document that lists something, so a list that moved fails here instead of passing unread. */
async function passage(file: string, pattern: RegExp) {
  const found = pattern.exec(await readFile(file, "utf8"))?.[1];
  assert.ok(found, `${file}: ${pattern}`);
  return found;
}

test("a role reads only topics that exist", async () => {
  const ids = agentTopics().map(({ id }) => id);
  const roles = await passage("docs/agent-roles.md", /^## Topics by role\n([\s\S]+?)\n## /m);
  for (const row of roles.split("\n").filter((line) => line.startsWith("| ") && line.includes("`")))
    for (const word of words(row.split(" | ")[1])) assert.ok(ids.includes(word), `docs/agent-roles.md: ${word}`);
});

// Most lists are generated; cli-docs.test.ts compares those.
test("the lists still written by hand have every CLI-only tool and warehouse command", async () => {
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
