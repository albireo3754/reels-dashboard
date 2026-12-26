import { toolGroups as groups, type ToolGroup, type ToolName } from "../tools";

export type { ToolGroup };
/**
 * Domain groups for `reels tools --group`, read from the tool registry. A CLI-only
 * filter: MCP clients do not see groups, and groups never become command words. A group's
 * name tried as one gets `groupList` instead.
 * The order is the order of `data.groups`.
 */
export const toolGroupIds = Object.keys(groups) as ToolGroup[];
/** The one-line summary of each group. */
export const toolGroups = Object.fromEntries(
  toolGroupIds.map((id) => [id, groups[id].summary]),
) as Record<ToolGroup, string>;

/** The `reels help agent` topic that covers each group; groups and topics do not match one to one. */
export const toolGroupGuide = Object.fromEntries(
  toolGroupIds.map((id) => [id, groups[id].guide]),
) as Record<ToolGroup, string>;
export const isToolGroup = (word: string): word is ToolGroup =>
  Object.hasOwn(toolGroups, word);
/** The command that lists a group's tools. */
export const groupList = (id: ToolGroup) => `reels tools --group ${id}`;

/** Exactly one group per tool: the one whose file defines it. */
export const toolGroupOf = Object.fromEntries(
  toolGroupIds.flatMap((id) => Object.keys(groups[id].tools).map((name) => [name, id])),
) as Record<ToolName, ToolGroup>;
