import type { z } from "zod";
import type { AgentPorts } from "../api/ports";

export type ImageResult = {
  /** Result field holding the `data:image/...;base64,` value. */
  field: string;
  /** Fields that also reach the caller as text; without them only an MCP image block is sent. */
  text?: readonly string[];
  /** Returned as an MCP image content block; false keeps it inside the JSON body (CLI `--out` only). */
  mcp?: false;
  /** Rejection text when the field is not a PNG data URL. */
  invalid?: string;
};

/** What a client should see before calling, besides `readOnly`. Only real effects belong here. */
export type ToolEffects = {
  /** Replaces or removes something that was there. */
  destructive?: true;
  /** Reaches outside this Mac: a connected account, a fetched public page, a signed-in browser. */
  openWorld?: true;
};

/**
 * What the MCP endpoint queues a call on; calls with the same key run one after another. A write that is already
 * protected by an `updatedAt` revision, by a busy error the caller is meant to see (EDITS_BUSY, BLOG_EXTRACT_BUSY,
 * ANALYSIS_BUSY) or by a store queue needs no key, and neither does a read.
 *
 * editor: the editor service runs one project operation at a time and refuses the rest with EDITOR_BUSY. These tools
 * also load a project, compare its `updatedAt` and then save, so two sessions would interleave the load and the save.
 * Queuing them gives the loser a real STALE_PROJECT instead of a misleading EDITOR_BUSY.
 *
 * analysis: one analysis run owns the app-wide provider and the `active.pid` lock. Starting and the selection runner
 * both claim it; queuing makes the second caller see ANALYSIS_BUSY only after the first has actually claimed it.
 *
 * photos-index: rebuilds the native Photos index, a single database that two concurrent syncs would both write.
 */
export type ToolLock = "editor" | "analysis" | "photos-index";

/** What an id names. One flag name serves several kinds: `--project-id` is a card, an editing project or an Edits project. */
export type IdKind =
  | "editor-project"
  | "content-card"
  | "edits-project"
  | "render-job"
  | "slowmo-job"
  | "download-job"
  | "download-copy"
  | "delivery-job"
  | "form"
  | "schedule";

export type JobOutcome = "running" | "done" | "failed" | "cancelled";
/**
 * How `--wait` follows the job a tool answers with. Every job names its id and its states its own way, so the tool
 * says which is which; a state left out here fails the type check, and one the app adds later ends the wait.
 */
export type ToolWait<Job extends { state: string } = { state: string }> = {
  /** Reads as "waiting for <name> job" and "the <name> keeps running". */
  name: string;
  /** The `reels` command that reads the job again, by `--job-id`. */
  poll: string;
  /** The field of the answer that holds the job's id. */
  idField: "id" | "jobId";
  states: Record<Job["state"], JobOutcome>;
  /** How far it is, for the progress line. */
  progress(job: Job): string;
  /** What to do after a job that ended this way, when its own error does not say. */
  hints?: Partial<Record<Job["state"], string>>;
  /** Set where callers know the failure as <prefix>_FAILED and <prefix>_CANCELLED instead of JOB_*. */
  errorPrefix?: string;
};

type ToolCli<Input> = {
  /** Example values, already quoted for a shell. An optional flag listed here joins the example. */
  sample?: Partial<Record<Extract<keyof Input, string>, string>>;
  /** Answers with a job that `--wait` can follow: both the tool that starts it and the one that reads it. */
  wait?: ToolWait;
  /** The kind of each id in the input, by field or by path (`reuse.projectId`). A refused id then says where to find one. */
  ids?: Partial<Record<Extract<keyof Input, string> | `${string}.${string}`, IdKind>>;
  /** The required id that may also stand alone, as in `reels get-content <id>`. Only a tool that reads has one. */
  positional?: string;
  /** Older fields by the field to use instead. They still work; usage and completion leave them out. */
  replacedBy?: Partial<Record<Extract<keyof Input, string>, Extract<keyof Input, string>>>;
  /**
   * Values that make a long answer shorter, best first. The first one a call does not have yet is what it is told to
   * add. A value other than a number has to be the field's default, and is named with the later ones.
   */
  smaller?: readonly Partial<Input>[];
};

/** An input field and the other command's flag that takes its value. A field alone goes to the flag of the same name. */
export type IdSource = string | { from: string; flag: string };
/** A `reels` command that only reads, flags included, with the id from the input if `by` is given. */
export type ReadCommand = { command: string; by?: IdSource };

/**
 * What an agent should do after a failed or uncertain call. The CLI guesses nothing: every write declares `state`,
 * `list` or `hint`, and every tool that takes a revision declares `revision`.
 */
export type ToolFailure = {
  /** Shows what the call left behind. */
  state?: ReadCommand;
  /** Used instead when the input does not carry the id `state` needs. A command with its flags, if it takes any. */
  list?: string;
  /** Returns the revision to send next time, at `field` under `.data`. */
  revision?: ReadCommand & { field: string };
  /** What to check when no command shows it, such as the output file, or what the read does not say. */
  hint?: string;
};

export interface ToolSpec<Schema extends z.ZodType> {
  /** One short line for `reels tools`. MCP clients do not see it. */
  summary: string;
  /** Sent to the model as is. */
  description: string;
  input: Schema;
  readOnly: boolean;
  effects?: ToolEffects;
  lock?: ToolLock;
  /** Left out of the MCP tool list. */
  cliOnly?: true;
  /** Set when the result carries an image. */
  image?: ImageResult;
  cli?: ToolCli<z.input<Schema>>;
  failure?: ToolFailure;
  /** Whether the call has to reach the running app. A tool does unless it says otherwise. */
  needsApp?: boolean;
  /** Handles one call. The input has already passed the schema. */
  run(ports: AgentPorts, input: z.output<Schema>): unknown;
}

/** Everything the MCP server and the `reels` CLI know about one tool. */
export type ToolRecord<Schema extends z.ZodType = z.ZodType> = ToolSpec<Schema> & { needsApp: boolean };

export const defineTool = <Schema extends z.ZodType>(tool: ToolSpec<Schema>): ToolRecord<Schema> => ({
  needsApp: true,
  ...tool,
});

/**
 * One domain group. The summary is what `reels tools --group` shows, and `guide` is the `reels help agent` topic
 * that covers its tools; MCP clients see neither.
 */
export const toolGroup = <Tools extends Record<`reels_${string}`, ToolRecord<any>>>(
  about: { summary: string; guide: string },
  tools: Tools,
) => ({ ...about, tools });
