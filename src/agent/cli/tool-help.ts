// The help page of one tool: `reels <tool> --help` has it as JSON, `reels help --plain` and `reels tools --plain` as text.
import { toolDefinitions, type IdKind, type ToolName, type ToolRecord } from "../tools";
import { padded } from "./plain";
import {
  effectMarks,
  showsOff,
  toolExample,
  toolFlags,
  toolOptionDocs,
  toolSlug,
  toolUsage,
  type ToolFlag,
} from "./tool-command";
import { groupList, toolGroupOf } from "./tool-groups";
import { idText } from "./tool-ids";

const flagType = (flag: ToolFlag) =>
  [
    flag.enum ? `one of ${flag.enum.join("|")}` : flag.type,
    ...(flag.format ? [flag.format] : []),
    ...(flag.pattern ? [`pattern ${flag.pattern}`] : []),
    flag.required ? "required" : "optional",
    ...(flag.default !== undefined ? [`default ${JSON.stringify(flag.default)}`] : []),
  ].join(", ");

/** What the ids in a field name: the field itself, or one inside it such as `reuse.projectId`. */
function idLines(name: ToolName, property: string) {
  const { cli }: ToolRecord = toolDefinitions[name];
  return Object.entries((cli?.ids ?? {}) as Record<string, IdKind>).flatMap(([path, kind]) => {
    if (path === property) return [idText(kind)];
    return path.startsWith(`${property}.`) ? [`${path.slice(property.length + 1)}: ${idText(kind)}`] : [];
  });
}

function flagLines(name: ToolName, flag: ToolFlag) {
  const aliases = flag.aliases ?? [];
  const alone = flag.positional ? `the value alone, as in reels ${toolSlug(name)} <id>` : undefined;
  return [
    `  ${flag.flag}  (${flagType(flag)})`,
    ...[
      ...(flag.description ? [flag.description] : []),
      ...idLines(name, flag.property),
      ...(aliases.length || alone
        ? [`Also: ${[aliases.join(", "), alone].filter(Boolean).join(aliases.length ? ", or " : "")}.`]
        : []),
      ...(showsOff(flag) ? [`${flag.off} turns it off.`] : []),
      ...(flag.replacedBy ? [`An older form; use ${flag.replacedBy}.`] : []),
    ].map((line) => `      ${line}`),
  ];
}

export function toolPage(name: ToolName) {
  const group = toolGroupOf[name];
  const flags = toolFlags(name);
  return [
    `reels ${toolSlug(name)}${effectMarks(name)}`,
    toolDefinitions[name].description,
    `Usage: ${toolUsage(name)}`,
    `Example: ${toolExample(name)}`,
    "Flags:",
    ...(flags.length ? flags.flatMap((flag) => flagLines(name, flag)) : ["  (none)"]),
    "CLI options:",
    ...padded(
      toolOptionDocs(name).map(({ flag, value, summary }) => [`${flag}${value ? ` ${value}` : ""}`, summary]),
    ),
    `Schema: reels tools ${toolSlug(name)}`,
    `Group: ${group} (${groupList(group)})`,
  ].join("\n");
}
