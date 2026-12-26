import type { ImageResult, ToolEffects } from "./tool";
import { toolRecord } from "./tools";

/** What a tool's result carries besides its JSON body; the MCP server and the `reels` CLI read it here. */
export const imageResultOf = (name: string): ImageResult | undefined => toolRecord(name)?.image;

/** Tool behaviour a client should see before calling. */
export const annotationsOf = (name: string): ToolEffects => toolRecord(name)?.effects ?? {};
