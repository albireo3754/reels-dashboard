import { readFileSync, readdirSync } from "node:fs";

/**
 * The text of skills/reels-cli/SKILL.md and of every skills/reels-cli/topics/<id>.md.
 * scripts/build-cli.mjs replaces these names with the files' contents when it builds
 * dist-cli/reels.mjs, so the bundle needs no repository; from source they are
 * undefined and the files are read instead.
 */
declare const __REELS_AGENT_GUIDE__: string | undefined;
declare const __REELS_AGENT_TOPICS__: Record<string, string> | undefined;

/** Repository path of the guide, relative to the root; the build reads the same file. */
export const agentGuidePath = "skills/reels-cli/SKILL.md";
/** Folder of the topic guides, relative to the root: one `<id>.md` per job. */
export const agentTopicsPath = "skills/reels-cli/topics";

const sourceFile = (relative: string) =>
  new URL(`../../../${relative}`, import.meta.url);

/** The agent guide that matches this CLI, and its skill name from the frontmatter. */
export function agentGuide(): { name: string; guide: string } {
  const guide =
    typeof __REELS_AGENT_GUIDE__ === "string"
      ? __REELS_AGENT_GUIDE__
      : readFileSync(sourceFile(agentGuidePath), "utf8");
  const name = /^---\n(?:.*\n)*?name: *(\S+)/.exec(guide)?.[1] ?? "reels-cli";
  return { name, guide };
}

export type AgentTopic = { id: string; title: string; summary: string; guide: string };

/** Every topic file's text by id, in id order. */
function topicTexts(): [string, string][] {
  const byId = ([a]: [string, string], [b]: [string, string]) => (a < b ? -1 : a > b ? 1 : 0);
  if (typeof __REELS_AGENT_TOPICS__ === "object" && __REELS_AGENT_TOPICS__)
    return Object.entries(__REELS_AGENT_TOPICS__).sort(byId);
  const folder = sourceFile(`${agentTopicsPath}/`);
  return readdirSync(folder)
    .filter((file) => file.endsWith(".md"))
    .map((file): [string, string] => [file.slice(0, -3), readFileSync(new URL(file, folder), "utf8")])
    .sort(byId);
}

/** A topic file starts with `# <title>`, then a one-line summary paragraph, then the guide. */
export function parseTopic(id: string, guide: string): AgentTopic {
  const lines = guide.split("\n");
  const title = /^# +(.+)$/.exec(lines[0] ?? "")?.[1]?.trim() ?? id;
  const summary = lines.slice(1).find((line) => line.trim() !== "")?.trim() ?? "";
  return { id, title, summary, guide };
}

/** The topic guides of this CLI version, in id order. */
export function agentTopics(): AgentTopic[] {
  return topicTexts().map(([id, guide]) => parseTopic(id, guide));
}
