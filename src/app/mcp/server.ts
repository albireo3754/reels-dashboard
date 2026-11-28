import { mcpResult, mcpError } from "../../shared/mcp-result";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { agentGuidance, annotationsOf, imageResultOf, toolDefinitions } from "../../features/agent-tools";
import { parseDataUrl } from "../../shared/lib/data-url";

/**
 * An image-returning tool's result as an MCP image block. The chosen text fields (or the whole
 * body without the image) stay in structuredContent, so a caller reads the same JSON as before.
 */
function imageResult(result: any, spec: { text?: readonly string[]; invalid?: string }): CallToolResult {
  const image = parseDataUrl(result.image);
  if (image?.mimeType !== "image/png") throw new Error(spec.invalid ?? "Invalid image result");
  const { image: _image, ...metadata } = result;
  const kept = spec.text ? Object.fromEntries(spec.text.map((field) => [field, result[field]])) : metadata;
  return {
    content: [
      { type: "image", data: image.data, mimeType: "image/png" },
      ...(spec.text ? [{ type: "text" as const, text: JSON.stringify(kept) }] : []),
    ],
    structuredContent: kept,
  };
}

export function createMcpServer(
  call: (name: string, args: unknown) => Promise<any>,
) {
  const server = new McpServer(
    { name: "reels-dashboard", version: "0.1.0" },
    { instructions: agentGuidance },
  );
  for (const [name, definition] of Object.entries(toolDefinitions)) {
    if ("cliOnly" in definition && definition.cliOnly) continue;
    const annotations = annotationsOf(name);
    const image = imageResultOf(name);
    server.registerTool(
      name,
      {
        description: definition.description,
        inputSchema: definition.input,
        annotations: {
          readOnlyHint: definition.readOnly,
          destructiveHint: annotations.destructive === true,
          openWorldHint: annotations.openWorld === true,
        },
      },
      async (args: unknown): Promise<CallToolResult> => {
        try {
          const result = await call(name, args);
          if (image && image.mcp !== false) return imageResult(result, image);
          return mcpResult(result);
        } catch (error) {
          return mcpError(error);
        }
      },
    );
  }
  return server;
}
