import { type ParseArgsOptionsConfig } from "node:util";
import { z } from "zod";
import { imageResultOf, toolDefinitions, type ToolName } from "../../features/agent-tools";

type ToolCliOption = {
  imageField?: string;
  wait?: boolean;
  /** Example values, already quoted for a shell. An optional flag listed here joins the example. */
  sample?: Record<string, string>;
};
/** The only hand-written tool metadata; schemas, image fields and annotations come from the definitions. */
export const cliOptions = {
  reels_set_source_board: { sample: { board: `'{"title":"Example","basis":"Footage quality","updatedAt":"2026-01-01T00:00:00Z","units":[]}'` } },
  reels_update_analysis_selection: { sample: { candidate: `'{"sampleId":"sample","usable":true,"reason":"human review"}'` } },
  reels_edits_ax_find: { sample: { selector: `'{"identifier":"editor.timecode"}'` } },
  reels_edits_ax_press: { sample: { target: `'{"pid":1,"root":"application","path":[0],"fingerprint":"observed-target"}'` } },
  reels_edits_ax_set_value: { sample: { target: `'{"pid":1,"root":"application","path":[0],"fingerprint":"observed-target"}'`, intent: "clip-volume", value: "0" } },
  reels_edits_open_project: { sample: { name: "'Example project'" } },
  reels_edits_menu: { sample: { path: "'File>Import Media'" } },
  reels_edits_clip_trim: { sample: { inSeconds: "0", outSeconds: "1" } },
  reels_preview_frame: { sample: { kind: "cover" } },
  reels_start_render: { wait: true, sample: { outputPath: "/abs/new.mov" } },
  reels_get_render_job: { wait: true },
  reels_update_project: { sample: { patch: `'{"cover":{"time":7.25}}'` } },
  reels_set_cover_source: { sample: { sourcePath: "/abs/cover.png" } },
  reels_photos_find: { sample: { date: "2026-01-15", mediaKind: "video", minDuration: "90", maxDuration: "150" } },
  reels_photos_search: { sample: { text: "cafe" } },
  reels_sync_planning: { sample: { weeklyTargets: `'{"blog":2,"naver-clip":3,"instagram":2,"youtube":1}'` } },
  reels_set_instagram_topics: { sample: { topics: `'{"123":"Example topic"}'` } },
  reels_start_icloud_download: { sample: { paths: `'["/Users/example/Library/Mobile Documents/com~apple~CloudDocs/Shared/clip.mov"]'` } },
  reels_set_youtube_watch: { sample: { videos: `'[{"label":"EP05","videoId":null}]'` } },
  reels_start_slowmo: { sample: { outputPath: "/abs/slow.mov", speed: "0.5" } },
  reels_convert_gif: { sample: { outputPath: "/abs/clip.gif", crop: `'{"x":0,"y":0.15,"width":1,"height":0.85}'` } },
} satisfies Partial<Record<ToolName, ToolCliOption>>;
export const toolCliOption = (name: ToolName): ToolCliOption => {
  const option = (cliOptions as Partial<Record<ToolName, ToolCliOption>>)[name] ?? {};
  const field = imageResultOf(name)?.field;
  return field ? { ...option, imageField: field } : option;
};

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

function editDistance(from: string, to: string) {
  let row = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (const [i, letter] of [...from].entries()) {
    const next = [i + 1];
    for (let j = 0; j < to.length; j++)
      next.push(
        Math.min(
          row[j + 1] + 1,
          next[j] + 1,
          row[j] + (letter === to[j] ? 0 : 1),
        ),
      );
    row = next;
  }
  return row[to.length];
}

export function didYouMean(value: string, extra: string[] = []) {
  return closest(value, [...extra, ...slugs.keys()]);
}

/** Up to three candidates near `value`, nearest first. */
export function closest(value: string, candidates: readonly string[]) {
  if (value.startsWith("-")) return [];
  const query = toolSlug(value.toLowerCase());
  const limit = Math.min(3, Math.max(1, Math.floor(query.length / 3)));
  const contains = (name: string) =>
    query.length >= 3 && (name.includes(query) || query.includes(name));
  const prefix = (name: string) => Number(name.startsWith(query));
  const gap = (name: string) => Math.abs(name.length - query.length);
  return candidates
    .map((name) => ({
      name,
      distance: contains(name) ? 0 : editDistance(query, name),
    }))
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
  return Object.entries(schema.properties ?? {}).map(([property, value]) => {
    const format = flagFormat(value);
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
    };
  });
}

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
  const flags = toolFlags(name);
  const { imageField, wait } = toolCliOption(name);
  return [
    `reels ${toolSlug(name)}`,
    ...flags
      .filter((flag) => flag.required)
      .map((flag) => flag.flag + placeholder(flag)),
    ...(imageField ? ["--out <path>"] : []),
    ...flags
      .filter((flag) => !flag.required)
      .map((flag) => `[${flag.flag}${placeholder(flag)}]`),
    ...(wait ? ["[--wait [--wait-timeout <s>]]"] : []),
  ].join(" ");
}

/** The first schema issue with its flag, so one stderr line says what to fix. */
export function issueSummary(
  name: ToolName,
  issues: readonly { path: PropertyKey[]; message: string }[],
) {
  const [first] = issues;
  if (!first) return "Invalid input.";
  const flag = toolFlags(name).find(
    ({ property }) => first.path.length === 1 && property === first.path[0],
  );
  const where = flag
    ? `${flag.flag} (${flag.property})`
    : first.path.map(String).join(".");
  const what = /received undefined$/.test(first.message)
    ? "required"
    : first.message;
  const more = issues.length > 1 ? ` (+${issues.length - 1} more)` : "";
  return `${where ? `${where}: ` : ""}${what}${more}`;
}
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
