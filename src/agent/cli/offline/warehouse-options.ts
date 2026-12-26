import type { Options, Values } from "../command";

const text = (value: string, summary: string) => ({ type: "string", value, summary }) as const;
const flag = (summary: string) => ({ type: "boolean", summary }) as const;

/** Every action takes them. */
const common = {
  db: text("path", "The warehouse file. Default: REELS_WAREHOUSE_PATH, else <profile>/warehouse.sqlite."),
  json: { ...flag("The output is JSON without it."), ignored: true },
} as const;
const plain = (summary: string) => ({ plain: flag(summary) });
const jsonInput = {
  file: text("json", "File with one JSON object, at most 2 MiB."),
  stdin: flag("Read that object from stdin."),
};
/** What a decision and a failure both record about where they came from. */
const origin = {
  "run-key": text("key", "The agent run it belongs to."),
  "run-dir": text("dir", "The same run, by its local folder."),
  "project-id": text("id", "The dashboard card it is about."),
  "event-id": text("id", "Your own id: repeating the same event with it adds nothing."),
};

export const syncOptions = {
  ...common,
  "reels-db": text("path", "The app's reels.sqlite."),
  "lake-db": text("path", "The lake database of observed posts."),
  "refs-dir": text("dir", "Folder of reference JSONL files."),
  "claude-dir": text("dir", "Claude session logs."),
  "codex-dir": text("dir", "Codex session logs."),
  "credits-file": text("path", "API credit ledger."),
  "agent-runs-dir": { ...text("dir", "Herdr run folders."), multiple: true },
  "agy-dir": text("dir", "agy session logs."),
} as const satisfies Options;
export const statusOptions = common;
export const schemaOptions = {
  ...common,
  table: text("name", "Only this table or view, with every column's type, unit and meaning."),
  ...plain("Text for people instead of JSON."),
} as const satisfies Options;
export const queryOptions = {
  ...common,
  limit: text("n", "At most this many rows, up to 1000. Default: 100."),
  ...plain("Indented JSON of the result alone."),
} as const satisfies Options;
export const searchOptions = {
  ...common,
  channel: text("reels|blog|naver-clip|youtube|card-news|project|agent", "Only this channel."),
  ownership: text("owned|reference|agent", "Only these. Agent records are left out unless asked for."),
  "entity-type": text("type", "Only this kind of record, such as reference_reel."),
  limit: text("n", "At most this many hits, up to 100. Default: 20."),
  include: text("metadata,metrics,cost", "Details to add to each hit, separated by commas. Default: none."),
} as const satisfies Options;
export const ingestReferenceOptions = { ...common, ...jsonInput } as const satisfies Options;
export const logDecisionOptions = {
  ...common,
  ...jsonInput,
  issue: text("text", "What had to be decided."),
  choice: text("text", "What was chosen."),
  rationale: text("text", "Why."),
  rollback: text("text", "How to undo it."),
  authority: text("cross_review|orchestrator_ops|human|unknown", "Who decided. Default: unknown."),
  status: text("decided|proposed|waiting_user|superseded|reverted|rejected", "Where it stands. Default: decided."),
  supersedes: text("id", "The earlier decision this one replaces, such as cli:sample."),
  reverts: flag("The earlier decision was undone, not only replaced."),
  "reverted-reason": text("text", "Why it was undone."),
  "decision-num": text("n", "Its number in the run."),
  ...origin,
} as const satisfies Options;
export const logFailureOptions = {
  ...common,
  ...jsonInput,
  message: text("text", "The error as printed. Secrets and personal details are masked before it is stored."),
  tool: text("name", "The tool or component that failed."),
  repo: text("name", "The repository it happened in."),
  "error-code": text("code", "The error's own code."),
  "root-cause": text("text", "What was wrong."),
  resolution: text("text", "What was done about it."),
  outcome: text("fixed|workaround|did_not_work|obsolete|investigating", "How that ended. Default: investigating."),
  "recurrence-key": text("hash", "The recorded failure this repeats, instead of --message."),
  provider: text("name", "Who recorded it."),
  "session-id": text("id", "The agent session it happened in."),
  ...origin,
} as const satisfies Options;
export const lookupFailureOptions = {
  ...common,
  message: { ...text("text", "The error at hand."), required: true },
  tool: text("name", "Only failures of this tool."),
  repo: text("name", "Only failures seen in this repository."),
  kind: text("kind", "The failure kind, such as command_failed."),
  "exit-code": text("n", "The exit code at hand."),
  limit: text("n", "At most this many, up to 100. Default: 10."),
} as const satisfies Options;

/** The event field an option fills, where its name is not the option's own. */
const eventFields: Readonly<Record<string, string>> = {
  rollback: "rollback_plan",
  tool: "tool_or_component",
  repo: "repo_key",
  provider: "recorded_by_provider",
  "session-id": "source_session_id",
};
export const eventField = (option: string) =>
  eventFields[option] ?? option.replaceAll("-", "_");
export const eventOption = (field: string) =>
  `--${Object.keys(eventFields).find((option) => eventFields[option] === field) ?? field.replaceAll("_", "-")}`;

export type SyncValues = Values<typeof syncOptions>;
export type SchemaValues = Values<typeof schemaOptions>;
export type QueryValues = Values<typeof queryOptions>;
export type SearchValues = Values<typeof searchOptions>;
export type IngestReferenceValues = Values<typeof ingestReferenceOptions>;
export type LogDecisionValues = Values<typeof logDecisionOptions>;
export type LogFailureValues = Values<typeof logFailureOptions>;
export type LookupFailureValues = Values<typeof lookupFailureOptions>;
