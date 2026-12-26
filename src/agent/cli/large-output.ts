// The warning on an answer that is too long to read whole, and the same call with a shorter answer.
import { toolDefinitions, type ToolName, type ToolRecord } from "../tools";
import { propertyFlag, shellArg, toolSlug } from "./tool-command";

/** A shell tool of an agent keeps about this much of an output and moves the rest to a file. */
export const largeOutput = 30_000;

export type Warning = { code: "LARGE_OUTPUT"; message: string; use?: string };

type Input = Record<string, unknown>;

/**
 * The call with the first of the tool's shorter forms that it does not have yet. A list is short by default, so a view
 * the call does not name does not hold up the next form, but the result names it: an app from before that default
 * answers a call without a view in full.
 */
export function smallerCall(name: ToolName, input: Input) {
  const { cli }: ToolRecord = toolDefinitions[name];
  const shorter = (key: string, value: unknown) => {
    const given = input[key];
    if (typeof value === "number") return typeof given !== "number" || given > value;
    return given !== undefined && given !== value;
  };
  const steps = (cli?.smaller ?? []) as readonly Input[];
  const step =
    steps.find((values) => Object.entries(values).some(([key, value]) => shorter(key, value))) ??
    steps.find((values) => Object.keys(values).some((key) => input[key] === undefined));
  if (!step) return undefined;
  const before: Input = Object.assign({}, ...steps.slice(0, steps.indexOf(step)));
  const flags = Object.entries({ ...before, ...input, ...step }).map(
    ([key, value]) => `--${propertyFlag(key)} ${shellArg(typeof value === "string" ? value : JSON.stringify(value))}`,
  );
  return ["reels", toolSlug(name), ...flags].join(" ");
}

export function largeOutputWarning(length: number, use?: string): Warning {
  return {
    code: "LARGE_OUTPUT",
    message: `This answer has ${length} characters; a shell tool may show only the start. ${
      use ? "The command in use has a shorter one." : "Save it to a file or pick fields with jq."
    }`,
    ...(use ? { use } : {}),
  };
}
