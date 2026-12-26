// The shape of a command that is not a tool of the app: most work without it. Its record holds the words, arguments and effects once; the
// router, help pages, completion, suggestions and `reels tools` all read them here, and a command file keeps only
// what the command does.
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import type { ToolEffects, ToolName } from "../tools";
import { CliError, type ErrorDetails } from "./outcome";
import { closest, markText } from "./tool-catalog";
import { parseArguments, wantsHelp, type CliIO } from "./tool-input";

/** A job `--wait` follows: what to report when a signal ends the wait. */
export type JobWait = { stopMessage: string; details: ErrorDetails };
/** What the command is doing now, which decides how a failure or a signal reads. */
export type Scope = {
  /** Aborted by SIGHUP, SIGINT or SIGTERM. */
  signal: AbortSignal;
  settle?: Promise<unknown>;
  tool?: ToolName;
  readOnly?: boolean;
  /** Set once work may have reached the app or the disk: how an interruption reads from then on. */
  inFlight?: ErrorDetails;
  /** Set once the job to wait for is known. */
  wait?: JobWait;
};
/**
 * `raw` replaces the JSON document with text for people. Only the opt-in text
 * forms set it (`help --plain`, `tools --plain`, `completion`); failures are
 * always JSON.
 */
export type Success = {
  tool?: ToolName;
  data: unknown;
  raw?: string;
  /** A child process already wrote this command's stdout (`blog-outreach`): print nothing, exit with this. */
  exitCode?: number;
  /** The command to use instead when this answer turns out too long to read whole. */
  smaller?: string;
};
/** What a built-in gets from the router besides its arguments. */
export type CommandContext = {
  io: CliIO;
  scope: Scope;
  /** Dispatches another argv, as `help <name>` does. */
  route(argv: string[]): Promise<Success>;
};

export type OptionRecord = {
  type: "string" | "boolean";
  /** What stands for the value in usage, such as `file`. */
  value?: string;
  /** The only values it takes. */
  choices?: readonly string[];
  required?: true;
  /** The id of a read of one thing, which may also stand alone. Its action has no positionals of its own. */
  positional?: true;
  /** May be repeated; the values arrive as a list. */
  multiple?: true;
  /** Taken for callers that add it by habit, and dropped: no page lists it and the action never sees it. */
  ignored?: true;
  summary: string;
};
export type Options = Record<string, OptionRecord>;
/** Every positional is required; `rest` takes one or more and stands last. */
export type PositionalRecord = {
  name: string;
  choices?: readonly string[];
  /** Fixed words it takes besides free text, for usage and completion. */
  words?: readonly string[];
  rest?: true;
  summary?: string;
};

type Text<O extends OptionRecord> = O extends { choices: readonly (infer Choice)[] } ? Choice : string;
type Value<O extends OptionRecord> = O extends { type: "boolean" } ? boolean : O extends { multiple: true } ? Text<O>[] : Text<O>;
/** The parsed options of an action. A required one is there and is not empty. */
export type Values<O extends Options> = {
  [Name in keyof O as O[Name] extends { required: true } ? Name : never]: Value<O[Name]>;
} & { [Name in keyof O as O[Name] extends { required: true } ? never : Name]?: Value<O[Name]> };

/** What help, completion and suggestions say about one action of a command. */
type ActionText<O extends Options> = {
  summary: string;
  /** What an agent has to know before calling it, below the summary on its help page. */
  notes?: string;
  /** Replaces the generated arguments in usage, where options depend on each other. */
  usage?: string;
  positionals?: readonly PositionalRecord[];
  options: O;
  /** Whether a call changes nothing. A function decides by the options, which are not checked yet when it runs. */
  readOnly: boolean | ((values: Values<O>) => boolean);
  effects?: ToolEffects;
  /** Other words that run it. */
  aliases?: readonly string[];
  /** Called by the program itself: it runs, and nothing lists or suggests it. */
  hidden?: true;
  examples: readonly string[];
};
export type ActionRecord<Context, O extends Options = Options> = ActionText<O> & {
  run(context: Context, values: Values<O>, positionals: string[]): Promise<Success> | Success;
};
/** Types an action's `run` by its own options: `const action = actionOf<Context>()`. */
export const actionOf =
  <Context>() =>
  <const O extends Options>(record: ActionRecord<Context, O>) =>
    record as unknown as ActionRecord<Context>;

type CommandText<Action extends ActionText<Options>> = {
  name: string;
  /** A command that is one action under the empty name takes this and `examples` from the action. */
  summary?: string;
  examples?: readonly string[];
  /** `partial`: it works without the app and does more with it. */
  needsApp: boolean | "partial";
  /** What is true of every action. */
  notes?: string;
  /** The `reels help agent` topic about it. */
  guide?: string;
  /** By the word after the command. A command without such words has one action, under the empty name. */
  actions: Record<string, Action>;
};
type FailedCall = { action: string; values: Values<Options>; readOnly: boolean; usage: string };
export type CommandRecord<Context> = CommandText<ActionRecord<Context>> & {
  /** What the actions work with. Built only for a call whose arguments were accepted. */
  context(base: CommandContext): Context;
  /** Turns an error of the services into what the CLI reports. */
  failure?(error: unknown, call: FailedCall): unknown;
};
/**
 * A command whose arguments another program reads. The actions here serve help, completion and suggestions only:
 * whatever follows a known action word is handed over untouched, mistakes included.
 */
export type PassthroughRecord = CommandText<ActionText<Options> & { readOnly: boolean }> & {
  /** Options every action takes, which may also stand before the action word. */
  globalOptions: Options;
  passthrough(base: CommandContext, action: string, args: string[]): Promise<Success>;
};
type AnyRecord = CommandText<ActionText<Options>> & { globalOptions?: Options };

/** What `reels tools` says about a command's effects. */
export type EffectSummary = { readOnly: boolean } & ToolEffects;
/**
 * A built-in command or global flag. The router, `reels tools`, completion and the unknown-name suggestions read it.
 */
export type Builtin = {
  /** argv[0]. A name starting with `-` is a global flag, not a command word. */
  name: string;
  /** Other argv[0] spellings that run this entry. */
  aliases?: readonly string[];
  usage?: string;
  /** What `reels help <name>` and `--help` print, ending in an example. */
  help?: string;
  /** Set on commands, not on global flags. */
  summary?: string;
  needsApp?: boolean | "partial";
  /** It explains or calls the others, so `reels tools` leaves it out of data.builtins. */
  aboutCli?: true;
  /** Its effects, for a command without action words. */
  effects?: EffectSummary;
  /** Its action words and their effects. */
  actions?: readonly ({ name: string } & EffectSummary)[];
  /** Words `reels completion` offers after this command. */
  completions?: () => readonly string[];
  /** Its options that take a value, for `reels completion`. */
  completionValues?: () => readonly string[];
  run(args: string[], context: CommandContext): Promise<Success> | Success;
};

const flagText = (name: string, { type, value, choices }: OptionRecord) =>
  `--${name}${type === "boolean" ? "" : ` <${choices?.join("|") ?? value ?? "text"}>`}`;
const positionalText = ({ name, choices, words = [], rest }: PositionalRecord) =>
  `<${(choices ?? [name, ...words]).join("|")}>${rest ? "..." : ""}`;
const listedOptions = (options: Options) => Object.entries(options).filter(([, { ignored }]) => !ignored);
function argumentText({ usage, options, positionals = [] }: ActionText<Options>) {
  if (usage !== undefined) return usage;
  const flags = listedOptions(options);
  return [
    ...flags.filter(([, { required }]) => required).map(([name, option]) => flagText(name, option)),
    ...positionals.map(positionalText),
    ...flags
      .filter(([, { required }]) => !required)
      .map(([name, option]) => `[${flagText(name, option)}]${option.multiple ? "..." : ""}`),
  ].join(" ");
}

const visible = (record: AnyRecord) => Object.entries(record.actions).filter(([, { hidden }]) => !hidden);
const actionWords = (record: AnyRecord) => visible(record).flatMap(([name, { aliases = [] }]) => [name, ...aliases]);
const resolveAction = (record: AnyRecord, word: string) =>
  Object.hasOwn(record.actions, word)
    ? word
    : Object.entries(record.actions).find(([, { aliases }]) => aliases?.includes(word))?.[0];

/** The usage line of one action, or of the whole command. */
export function commandUsage(record: AnyRecord, action?: string) {
  const single = record.actions[""];
  if (action === undefined && !single)
    return `reels ${record.name} <${visible(record).map(([name]) => name).join("|")}> [options]`;
  const name = action ?? "";
  return ["reels", record.name, name, argumentText(record.actions[name])].filter(Boolean).join(" ");
}

const effectsOf = ({ readOnly, effects }: ActionText<Options>): EffectSummary => ({
  readOnly: readOnly === true,
  ...effects,
});
const marksOf = (action: ActionText<Options>) => markText(effectsOf(action));
const closing = (record: AnyRecord, examples: readonly string[]) => [
  ...(record.needsApp === false ? ["Works without the app."] : []),
  ...examples.map((example) => `Example: ${example}`),
  ...(record.guide ? [`Guide: reels help agent ${record.guide}`] : []),
];

/** Everything about one action: its arguments, every option, notes and examples. */
function actionPage(record: AnyRecord, name: string) {
  const alone = (option: OptionRecord) =>
    option.positional ? ` Also the value alone: ${["reels", record.name, name, `<${option.value}>`].filter(Boolean).join(" ")}.` : "";
  const action = record.actions[name];
  const { summary, notes, options, positionals = [], aliases = [], examples } = action;
  const single = name === "";
  return [
    `Usage: ${commandUsage(record, name)}`,
    `${summary}${marksOf(action)}`,
    ...(notes ? [notes] : []),
    ...(single && record.notes ? [record.notes] : []),
    ...positionals.flatMap((positional) => (positional.summary ? [`  ${positionalText(positional)}  ${positional.summary}`] : [])),
    ...listedOptions({ ...options, ...record.globalOptions }).map(
      ([flag, option]) => `  ${flagText(flag, option)}  ${option.summary}${option.multiple ? " Repeatable." : ""}${alone(option)}`,
    ),
    ...aliases.map((alias) => `Alias: reels ${record.name} ${alias}`),
    ...closing(record, examples),
  ].join("\n");
}

/** The command's page: each action with its arguments, and what is true of all of them. */
function commandPage(record: AnyRecord) {
  if (record.actions[""]) return actionPage(record, "");
  return [
    `Usage: ${commandUsage(record)}`,
    record.summary,
    `Commands, each explained by reels ${record.name} <command> --help:`,
    ...visible(record).flatMap(([name, action]) => [
      `  ${[name, argumentText(action)].filter(Boolean).join(" ")}`,
      `      ${action.summary}${marksOf(action)}`,
    ]),
    ...(record.globalOptions
      ? ["Every command also takes:", ...Object.entries(record.globalOptions).map(([flag, option]) => `  ${flagText(flag, option)}  ${option.summary}`)]
      : []),
    ...(record.notes ? [record.notes] : []),
    ...closing(record, record.examples ?? []),
  ].join("\n");
}

const showHelp = (text: string): Success => ({ data: { help: text } });
const listed = (words: readonly string[], last = "or") =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;

const missingAction = (record: AnyRecord) =>
  new CliError("USAGE", `${record.name} needs a command first: ${listed(visible(record).map(([name]) => name))}.`, {
    usage: commandUsage(record),
  });
const unknownAction = (record: AnyRecord, word: string) =>
  new CliError(
    "USAGE",
    `Unknown ${record.name} command: ${word}. Commands: ${visible(record).map(([name]) => name).join(", ")}.`,
    { didYouMean: closest(word, actionWords(record)), usage: commandUsage(record) },
  );

/** Only what `parseArgs` reads, without the words for people. */
const parseConfig = (options: Options): ParseArgsOptionsConfig =>
  Object.fromEntries(Object.entries(options).map(([name, { type, multiple }]) => [name, { type, multiple: multiple ?? false }]));

/** Reads an action's arguments by its record: known options once each, allowed values, and everything required. */
function parseAction(record: AnyRecord, name: string, args: string[]) {
  const { options, positionals: places = [] } = record.actions[name];
  const usage = commandUsage(record, name);
  const label = name || record.name;
  const refuse = (message: string) => new CliError("USAGE", message, { usage });
  const alone = Object.keys(options).find((flag) => options[flag].positional);
  const { values, positionals } = parseArguments(args, parseConfig(options), usage, {
    allowPositionals: places.length > 0 || alone !== undefined,
    suggest: listedOptions(options).map(([flag]) => flag),
  });
  for (const [flag, { ignored }] of Object.entries(options)) if (ignored) delete values[flag];
  if (alone && positionals.length) {
    const [id, ...more] = positionals.splice(0);
    if (more.length) throw refuse(`Unexpected argument '${more[0]}'. ${label} reads one id per call.`);
    if (values[alone] !== undefined) throw refuse(`--${alone} was given more than once: '${id}' and --${alone} mean the same.`);
    values[alone] = id;
  }
  const extra = positionals[places.length];
  if (extra !== undefined && !places.at(-1)?.rest)
    throw refuse(`Unexpected argument '${extra}': ${label} takes ${places.map(positionalText).join(" ")}. Quote a value that has spaces.`);
  for (const [flag, { choices }] of Object.entries(options)) {
    const value = values[flag];
    if (choices && typeof value === "string" && !choices.includes(value)) throw refuse(`--${flag} must be ${listed(choices)}.`);
  }
  const missing = [
    ...Object.entries(options).flatMap(([flag, { required }]) => (required && !values[flag] ? [`--${flag}`] : [])),
    ...places.filter((_, index) => !positionals[index]).map(positionalText),
  ];
  if (missing.length) throw refuse(`${label} needs ${listed(missing, "and")}.`);
  return { values: values as Values<Options>, positionals, usage };
}

/** What an argv asks of a command: a help page, or an action with its arguments still unread. */
function findAction(record: AnyRecord, args: string[]): { help: string } | { action: string; rest: string[] } {
  if (record.actions[""])
    return wantsHelp(args, parseConfig(record.actions[""].options))
      ? { help: commandPage(record) }
      : { action: "", rest: args };
  const [word, ...rest] = args;
  if (word === undefined) return { help: commandPage(record) };
  const action = resolveAction(record, word);
  if (action === undefined) {
    if (wantsHelp(args)) return { help: commandPage(record) };
    throw word.startsWith("-") ? missingAction(record) : unknownAction(record, word);
  }
  return wantsHelp(rest, parseConfig(record.actions[action].options))
    ? { help: actionPage(record, action) }
    : { action, rest };
}

/** Runs one call of a command. `context` is asked for only after the arguments were accepted. */
export async function runCommand<Context>(
  record: CommandRecord<Context>,
  args: string[],
  scope: Pick<Scope, "readOnly">,
  context: () => Context,
): Promise<Success> {
  const found = findAction(record, args);
  if ("help" in found) return showHelp(found.help);
  const { action, rest } = found;
  const { options, readOnly, run } = record.actions[action];
  // Before the arguments are checked, so a mistake in a read also reads as one.
  scope.readOnly =
    typeof readOnly === "function"
      ? readOnly(parseArgs({ args: rest, options: parseConfig(options), strict: false }).values as Values<Options>)
      : readOnly;
  const { values, positionals, usage } = parseAction(record, action, rest);
  const ready = context();
  try {
    return await run(ready, values, positionals);
  } catch (error) {
    // A refusal that says no retry is not about the arguments, so usage would mislead.
    if (error instanceof CliError && error.code === "USAGE" && !error.details.usage && !error.details.retry)
      throw new CliError(error.code, error.message, { usage, ...error.details });
    throw record.failure ? record.failure(error, { action, values, readOnly: scope.readOnly, usage }) : error;
  }
}

/** The first word that is not an option or a global option's value: the action another program will run. */
function handedAction({ globalOptions }: PassthroughRecord, args: string[]) {
  for (let index = 0; index < args.length; index++) {
    const token = args[index];
    if (!token.startsWith("-")) return token;
    if (Object.hasOwn(globalOptions, token.slice(2)) && globalOptions[token.slice(2)].type === "string") index++;
  }
  return undefined;
}

async function runPassthrough(record: PassthroughRecord, args: string[], base: CommandContext): Promise<Success> {
  const word = handedAction(record, args);
  const action = word === undefined ? undefined : resolveAction(record, word);
  if (!args.length || args.includes("--help") || args.includes("-h"))
    return showHelp(action === undefined ? commandPage(record) : actionPage(record, action));
  if (word === undefined) throw missingAction(record);
  if (action === undefined) throw unknownAction(record, word);
  base.scope.readOnly = record.actions[action].readOnly;
  return record.passthrough(base, action, args);
}

/** The built-in that a record describes. */
export function defineCommand<Context>(record: CommandRecord<Context> | PassthroughRecord): Builtin {
  const text: AnyRecord = record;
  const shown = visible(text);
  const single = text.actions[""];
  const options = Object.assign({}, ...shown.map(([, action]) => action.options), text.globalOptions) as Options;
  return {
    name: text.name,
    usage: commandUsage(text),
    help: commandPage(text),
    summary: text.summary ?? single?.summary,
    needsApp: text.needsApp,
    ...(single
      ? { effects: effectsOf(single) }
      : { actions: shown.map(([name, action]) => ({ name, ...effectsOf(action) })) }),
    completions: () => [
      ...(single ? [] : actionWords(text)),
      ...shown.flatMap(([, { positionals = [] }]) => positionals.flatMap(({ choices = [], words = [] }) => [...choices, ...words])),
      ...listedOptions(options).map(([name]) => `--${name}`),
      "--help",
    ],
    completionValues: () =>
      Object.entries(options).flatMap(([name, { type }]) => (type === "string" ? [`--${name}`] : [])),
    run: (args, base) =>
      "passthrough" in record
        ? runPassthrough(record, args, base)
        : runCommand(record, args, base.scope, () => record.context(base)),
  };
}
