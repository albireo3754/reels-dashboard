import type { z } from "zod";
import { codedError } from "../../../shared/lib/errors";
import { toolRecord } from "../model/tools";
import type { AgentPorts } from "./ports";

/** The first refused field on one line. A client that checked the same schema never gets here; an older one does. */
function invalidInput([first, ...more]: z.core.$ZodIssue[]) {
  const field = first.path.join(".");
  const rest = more.length ? ` (${more.length} more)` : "";
  return codedError("INVALID_INPUT", `INVALID_INPUT: ${field ? field + ": " : ""}${first.message.replace(/\s+/g, " ")}${rest}`);
}

/** Checks the input against the tool's schema and runs its record. MCP and the CLI socket share the result. */
export function createAgentDispatch(ports: AgentPorts) {
  return async (name: string, args: unknown): Promise<unknown> => {
    const tool = toolRecord(name);
    if (!tool) throw new Error("UNKNOWN_TOOL: 지원하지 않는 도구예요.");
    const input = tool.input.safeParse(args);
    if (!input.success) throw invalidInput(input.error.issues);
    return tool.run(ports, input.data);
  };
}
