// Invocation-local settings: never rewrite user config, credentials or AGENTS.md.
// Context arrives on stdin, so the child registers no MCP server at all.
import {
  codexChildEnvironment,
  withUserBinDirs,
} from "../../shared/node/codex-child-env";

export function analysisCodexSettings() {
  const values: Record<string, string | number | boolean | string[]> = {
    approval_policy: "never",
    project_doc_max_bytes: 0,
    "skills.max_context_tokens": 1,
    web_search: "disabled",
    "memories.use_memories": false,
    "memories.generate_memories": false,
  };
  return [
    ...[
      "apps",
      "plugins",
      "memories",
      "shell_tool",
      "skill_search",
      "multi_agent",
    ].flatMap((f) => ["--disable", f]),
    ...Object.entries(values).flatMap(([k, v]) => [
      "-c",
      `${k}=${JSON.stringify(v)}`,
    ]),
  ];
}
export function analysisCodexEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  lookup: { exists?: (dir: string) => boolean; home?: string } = {},
): NodeJS.ProcessEnv {
  return withUserBinDirs(
    {
      ...codexChildEnvironment(source),
      // Rust's own logs from codex would otherwise fill the app's stderr.
      RUST_LOG: "error",
      // Automated jobs must not start/rebind an interactive local-channel bridge.
      CODEX_LOCAL_CHANNEL_DISABLED: "1",
    },
    lookup.exists,
    lookup.home,
  );
}
