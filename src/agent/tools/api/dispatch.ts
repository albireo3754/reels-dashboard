import { toolRecord } from "../model/tools";
import type { AgentPorts } from "./ports";

/** Checks the input against the tool's schema and runs its record. MCP and the CLI socket share the result. */
export function createAgentDispatch(ports: AgentPorts) {
  return async (name: string, args: unknown): Promise<unknown> => {
    const tool = toolRecord(name);
    if (!tool) throw new Error("UNKNOWN_TOOL: 지원하지 않는 도구예요.");
    return tool.run(ports, tool.input.parse(args));
  };
}
