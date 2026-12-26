import { type ParseArgsOptionsConfig } from "node:util";
import { z } from "zod";
import {
  toolDefinitions,
  type IdKind,
  type ToolEffects,
  type ToolName,
  type ToolRecord,
} from "../tools";
import { toolGroupOf } from "./tool-groups";

/** The CLI side of a tool's record: its example values, `--wait`, and the result field that `--out` saves. */
export function toolCliOption(name: ToolName) {
  const { cli, image }: ToolRecord = toolDefinitions[name];
  return {
    sample: cli?.sample as Record<string, string> | undefined,
    wait: cli?.wait,
    imageField: image?.field,
  };
}

/** What a call does besides answering, as help and `--plain` mark it after the name: " (read-only)", " (destructive, open-world)". */
export function effectMarks(name: ToolName) {
  const { readOnly, effects }: ToolRecord = toolDefinitions[name];
  return markText({ readOnly, ...effects });
}
export function markText({ readOnly, destructive, openWorld }: { readOnly: boolean } & ToolEffects) {
  const marks = [
    ...(readOnly ? ["read-only"] : []),
    ...(destructive ? ["destructive"] : []),
    ...(openWorld ? ["open-world"] : []),
  ];
  return marks.length ? ` (${marks.join(", ")})` : "";
}

export const reservedOptions = {
  input: { type: "string" },
  "input-file": { type: "string" },
  timeout: { type: "string" },
  out: { type: "string" },
  wait: { type: "boolean" },
  "wait-timeout": { type: "string" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

/** Above this a timer overflows and Node fires it after 1 ms. */
export const maxWaitSeconds = 2_147_483;

export const toolNames = Object.keys(toolDefinitions) as ToolName[];
export const toolSlug = (name: string) =>
  name.replace(/^reels_/, "").replaceAll("_", "-");
export const propertyFlag = (property: string) =>
  property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
const slugs = new Map(toolNames.map((name) => [toolSlug(name), name]));
/** Takes the full name, the slug, or `get_project` as the guidance text writes it. */
export const resolveTool = (value: string) => slugs.get(toolSlug(value));

/** Letters added, dropped, replaced or swapped with their neighbor, each counted once. */
function editDistance(from: string, to: string) {
  let before: number[] = [];
  let row = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (const [i, letter] of [...from].entries()) {
    const next = [i + 1];
    for (let j = 0; j < to.length; j++)
      next.push(
        Math.min(
          row[j + 1] + 1,
          next[j] + 1,
          row[j] + (letter === to[j] ? 0 : 1),
          i > 0 && j > 0 && letter === to[j - 1] && from[i - 1] === to[j]
            ? before[j - 1] + 1
            : Infinity,
        ),
      );
    before = row;
    row = next;
  }
  return row[to.length];
}

/** Commands near `value`. A tool also goes by its group: `edits-publish` is publish-instagram. */
export function didYouMean(value: string, extra: string[] = []) {
  const groupOf = (slug: string) => {
    const name = slugs.get(slug);
    return name && toolGroupOf[name];
  };
  return closest(value, [...extra, ...slugs.keys()], groupOf);
}

/** Flags near a mistyped one. One that turns something off is offered only for one that does. */
export function closestFlags(value: string, names: readonly string[]) {
  const off = (name: string) => name.startsWith("no-");
  const word = value.replace(/^--/, "");
  return closest(word, names.filter((name) => off(name) === off(word))).map((name) => `--${name}`);
}

/** The words of a name in the singular, so `get-forms` has those of form-get. */
const wordsOf = (name: string) => name.split("-").map((word) => word.replace(/(?<=..)s$/, ""));

/**
 * Up to three candidates near `value`, nearest first: close spelling, one inside the other, or all of its words in
 * any order. `extraWord` gives a candidate one more word to be known by.
 */
export function closest(
  value: string,
  candidates: readonly string[],
  extraWord?: (name: string) => string | undefined,
) {
  if (value.startsWith("-")) return [];
  const query = toolSlug(value.toLowerCase());
  const words = wordsOf(query);
  const allIn = (known: string[]) => words.length > 1 && words.every((word) => known.includes(word));
  const limit = Math.min(3, Math.max(1, Math.floor(query.length / 3)));
  const contains = (name: string) =>
    query.length >= 3 && (name.includes(query) || query.includes(name));
  const distance = (name: string) => {
    if (contains(name) || allIn(wordsOf(name))) return 0;
    // Known by its extra word: after the names that hold every word themselves.
    if (allIn([...wordsOf(name), ...wordsOf(extraWord?.(name) ?? "")])) return 0.5;
    return editDistance(query, name);
  };
  const prefix = (name: string) => Number(name.startsWith(query));
  const gap = (name: string) => Math.abs(name.length - query.length);
  return candidates
    .map((name) => ({ name, distance: distance(name) }))
    .filter(({ distance }) => distance <= limit)
    .sort(
      (a, b) =>
        a.distance - b.distance ||
        prefix(b.name) - prefix(a.name) ||
        gap(a.name) - gap(b.name),
    )
    .slice(0, 3)
    .map(({ name }) => name);
}

type JsonSchema = {
  properties?: Record<
    string,
    {
      type?: unknown;
      enum?: unknown[];
      format?: string;
      pattern?: string;
      description?: string;
      default?: unknown;
    }
  >;
  required?: string[];
};
export const toolSchema = (name: ToolName) =>
  z.toJSONSchema(toolDefinitions[name].input, { io: "input" });

export type ToolFlag = {
  flag: string;
  property: string;
  type: string;
  required: boolean;
  enum?: unknown[];
  format?: string;
  pattern?: string;
  description?: string;
  default?: unknown;
  /** What the id names. */
  idKind?: IdKind;
  /** Other flags with the same meaning. Usage has only `flag`. */
  aliases?: string[];
  /** The flag that sets a boolean to false. */
  off?: string;
  /** The value may also stand alone, without a flag. */
  positional?: true;
  /** The flag to use instead of this older one. */
  replacedBy?: string;
};
const patternNames: Record<string, string> = {
  "^\\/.*": "abs-path",
  "^\\d{4}-\\d{2}-\\d{2}$": "YYYY-MM-DD",
  "^[a-f0-9]{64}$": "hex64",
};
/** Zod's own `starts_with` says nothing about the value, so a known pattern is named instead. */
const flagFormat = (value: { format?: string; pattern?: string }) =>
  patternNames[value.pattern ?? ""] ??
  (value.format === "starts_with" ? undefined : value.format);
export function toolFlags(name: ToolName): ToolFlag[] {
  const schema = toolSchema(name) as JsonSchema;
  const { cli }: ToolRecord = toolDefinitions[name];
  const ids = cli?.ids as Record<string, IdKind> | undefined;
  const replacedBy = cli?.replacedBy as Record<string, string> | undefined;
  const properties = Object.entries(schema.properties ?? {});
  const oneId = onlyId(schema);
  return properties.map(([property, value]) => {
    const format = flagFormat(value);
    const aliases = [
      // The word the content tools, their answers and the guides use for a card.
      ...(property === "projectId" && ids?.[property] === "content-card" ? ["--content-id"] : []),
      ...(property === oneId ? ["--id"] : []),
    ];
    return {
      flag: `--${propertyFlag(property)}`,
      property,
      type: typeof value.type === "string" ? value.type : "json",
      required: schema.required?.includes(property) ?? false,
      ...(value.enum ? { enum: value.enum } : {}),
      ...(format ? { format } : {}),
      ...(value.pattern && !value.format ? { pattern: value.pattern } : {}),
      ...(value.description ? { description: value.description } : {}),
      ...(value.default !== undefined ? { default: value.default } : {}),
      ...(ids?.[property] ? { idKind: ids[property] } : {}),
      ...(aliases.length ? { aliases } : {}),
      ...(value.type === "boolean" ? { off: `--no-${propertyFlag(property)}` } : {}),
      ...(cli?.positional === property ? { positional: true as const } : {}),
      ...(replacedBy?.[property] ? { replacedBy: `--${propertyFlag(replacedBy[property])}` } : {}),
    };
  });
}

/** The field `--id` can only mean: the one id among the required fields, where no field is called `id` itself. */
function onlyId({ properties = {}, required = [] }: JsonSchema) {
  const [property, ...more] = required.filter((name) => /Ids?$/.test(name));
  return property && !more.length && !properties.id && properties[property].type === "string" ? property : undefined;
}

/** The flags usage and completion offer: all but the older forms. */
export const currentFlags = (name: ToolName) => toolFlags(name).filter(({ replacedBy }) => !replacedBy);
/** Whether the flag that turns it off is worth showing: not where off is what it is without a flag. */
export const showsOff = ({ off, default: value }: ToolFlag) => off !== undefined && value !== false;

const placeholder = ({ type, enum: values, format }: ToolFlag) =>
  type === "boolean"
    ? ""
    : values
      ? ` <${values.join("|")}>`
      : ["object", "array", "json"].includes(type)
        ? " '<json>'"
        : ` <${format === "date-time" ? "iso-datetime" : (format ?? type)}>`;
/** Usage with real values wherever the schema or `sample` supplies one. */
export function toolExample(name: ToolName) {
  const { imageField, wait, sample } = toolCliOption(name);
  return [
    `reels ${toolSlug(name)}`,
    ...toolFlags(name)
      .filter((flag) => flag.required || sample?.[flag.property] !== undefined)
      .map((flag) => {
        const value = sample?.[flag.property] ?? flag.enum?.[0];
        return value === undefined
          ? flag.flag + placeholder(flag)
          : `${flag.flag} ${value}`;
      }),
    ...(imageField ? ["--out frame.png"] : []),
    ...(wait ? ["--wait"] : []),
  ].join(" ");
}
export function toolUsage(name: ToolName) {
  const flags = currentFlags(name);
  const { imageField, wait } = toolCliOption(name);
  return [
    `reels ${toolSlug(name)}`,
    ...flags
      .filter((flag) => flag.required)
      .map((flag) => flag.flag + placeholder(flag)),
    ...(imageField ? ["--out <path>"] : []),
    ...flags
      .filter((flag) => !flag.required)
      .map((flag) => `[${flag.flag}${showsOff(flag) ? `|${flag.off}` : placeholder(flag)}]`),
    ...(wait ? ["[--wait [--wait-timeout <s>]]"] : []),
  ].join(" ");
}

type Issue = { path: PropertyKey[]; message: string };
const fieldPath = (path: PropertyKey[]) => path.map(String).join(".");
/** The first schema issue and how many more there are, so one stderr line says what to fix. */
export function firstIssue(issues: readonly Issue[], nameOf = fieldPath) {
  const [first] = issues;
  if (!first) return "Invalid input.";
  const where = nameOf(first.path);
  const what = /received undefined$/.test(first.message)
    ? "required"
    : first.message;
  const more = issues.length > 1 ? ` (+${issues.length - 1} more)` : "";
  return `${where ? `${where}: ` : ""}${what}${more}`;
}
/** The same for a tool, with the flag of the field. */
export const issueSummary = (name: ToolName, issues: readonly Issue[]) =>
  firstIssue(issues, (path) => {
    const flag = toolFlags(name).find(
      ({ property }) => path.length === 1 && property === path[0],
    );
    return flag ? `${flag.flag} (${flag.property})` : fieldPath(path);
  });
export function toolOptionDocs(name: ToolName) {
  const { imageField, wait } = toolCliOption(name);
  return [
    {
      flag: "--input",
      value: "<json|->",
      summary: "Whole input as JSON; - reads stdin. Replaces the schema flags.",
    },
    {
      flag: "--input-file",
      value: "<path>",
      summary: "Whole input from a JSON file.",
    },
    {
      flag: "--timeout",
      value: "<s>",
      summary: "Limit for one app call, up to 180. Default 180.",
    },
    ...(imageField
      ? [
          {
            flag: "--out",
            value: "<path>",
            required: true,
            summary: "New file for the image.",
          },
        ]
      : []),
    ...(wait
      ? [
          {
            flag: "--wait",
            summary: "Wait for the job to reach a terminal state.",
          },
          {
            flag: "--wait-timeout",
            value: "<s>",
            summary: `Stop waiting after this long, up to ${maxWaitSeconds}; the job keeps running. Default none.`,
          },
        ]
      : []),
  ];
}
