// The dependency rules of src, read by check-architecture.mjs. Paths are relative to src/ unless they start
// with another repository folder. A new domain name, external package or exception is one line here (or in
// architecture-baseline.json for an import), so it shows up in review.

/** Business domains. `domain`, `backend` and `desktop/ipc` may use only these names. */
export const domains = [
  "content", "workflow", "photos", "credit", "workbench", "planning", "publishing", "editing", "blog",
  "transcription", "analysis", "autopilot", "insights", "scheduler", "briefing", "reporting",
];

/** Where the names are checked, with the extra ones that hold no business rule of their own. */
export const domainFolders = {
  domain: domains,
  backend: [...domains, "storage", "warehouse", "migration"],
  "desktop/ipc": [...domains, "register"],
};

const neutral = ["process", "Buffer", "__dirname"];
const dom = ["window", "document", "localStorage", "sessionStorage", "navigator"];
const belowBackend = ["shared/lib", "shared/node", "domain", "engine"];
const belowAgent = [...belowBackend, "backend", "middleware"];
const agent = {
  allow: [...belowAgent, "agent", "agent/batch"],
  externals: ["node:*", "zod", "yaml", "@modelcontextprotocol/server", "packages/briefing/model", "package.json"],
  forbiddenGlobals: dom,
};

/**
 * A file belongs to the zone with the longest matching path. `allow` lists the zones (or single files) it
 * may import, `externals` the packages and files outside src. Type imports count.
 */
export const zones = {
  "shared/lib": { allow: ["shared/lib"], externals: ["zod"], forbiddenGlobals: [...neutral, ...dom] },
  "shared/node": { allow: ["shared/lib", "shared/node"], externals: ["node:*"], forbiddenGlobals: dom },
  domain: {
    allow: ["shared/lib", "domain"],
    externals: ["zod", "yaml", "croner", "packages/briefing/model"],
    forbiddenGlobals: [...neutral, ...dom],
  },
  engine: {
    allow: belowBackend,
    externals: ["node:*", "zod", "@napi-rs/canvas", "openai", "@anthropic-ai/sdk"],
    forbiddenGlobals: dom,
  },
  backend: {
    allow: [...belowBackend, "backend"],
    externals: [
      "node:*", "zod", "yaml", "croner", "node-pty", "muse-client", "@openai/codex-sdk", "@langchain/langgraph",
      "@langchain/langgraph-checkpoint-sqlite", "@xmldom/xmldom", "node-html-parser", "packages/briefing/model",
      "packages/icloud-object-sdk", "packages/instagram-insights",
    ],
    forbiddenGlobals: dom,
  },
  // Neutral ground: the desktop, the web demo and the browser client share these contracts.
  "middleware/ipc": { allow: ["shared/lib", "domain", "middleware/ipc"], externals: [], forbiddenGlobals: neutral },
  middleware: {
    allow: [...belowAgent, "middleware/ipc"],
    externals: ["node:*", "zod", "@modelcontextprotocol/server", "@openai/codex-sdk", "@opentelemetry/*"],
    forbiddenGlobals: dom,
  },
  agent,
  "agent/batch": { ...agent, externals: [...agent.externals, "@playwright/test"] },
  frontend: {
    allow: ["shared/lib", "domain", "middleware/ipc", "frontend"],
    externals: [
      "react", "react-dom", "react-markdown", "remark-gfm", "remark-breaks", "@xterm/*",
      "packages/briefing/model", "packages/briefing/ui",
    ],
    forbiddenGlobals: neutral,
  },
  desktop: {
    allow: [...belowAgent, "middleware/ipc", "agent", "agent/batch", "desktop"],
    externals: ["electron", "node:*", "zod", "@modelcontextprotocol/server"],
    forbiddenGlobals: [],
  },
  "desktop/preload.ts": {
    allow: ["shared/lib", "domain", "middleware/ipc", "desktop/build-identity.ts"],
    externals: ["electron"],
    forbiddenGlobals: [],
  },
};

/** Inside frontend a file imports its own row or an earlier one. A folder that is not listed has no place. */
export const frontendOrder = [["ui", "blog-frame"], ["features"], ["screens"], ["shell"], ["main.tsx"]];
/** Folders whose subfolders do not import each other. A file directly inside, like screens/pages.ts, is shared. */
export const isolatedPeers = ["frontend/features", "frontend/screens"];

/** Folders outside src that src must not import, and what the first two may use from src. */
export const outsideFolders = ["scripts", "pipelines", "tools", "apps"];
export const outsideCallers = {
  folders: ["scripts", "pipelines"],
  allow: ["shared/lib", "shared/node", "domain", "engine", "backend", "agent/batch", "agent/evals"],
};

/** Everything src/desktop may hold directly. A service belongs in backend, so a new name here is a decision. */
export const desktopEntries = [
  "main.ts", "preload.ts", "build-identity.ts", "runtime-paths.ts", "services.ts", "analysis-context-mcp.ts", "analysis-context-server.ts",
  "windows", "lifecycle", "ipc",
];

/** Folder cycles are looked for among the direct children of each of these. */
export const cycleFolders = ["domain", "engine", "backend"];

/** A folder with an index.ts is used through it. Here a caller may read the files behind the index. */
export const sealExceptions = [
  { from: "src/agent/", folder: "agent/tools", reason: "the MCP and CLI adapters of the same layer read the definitions" },
  { from: "tests/", folder: "backend/warehouse", reason: "the warehouse tests check its readers and journals directly" },
];

/** ipcMain is reached from one place, so no channel skips the sender check. */
export const ipcMainFiles = ["desktop/ipc/register.ts"];

/** Files that may load a module by a path the check cannot read. */
export const loadExceptions = [
  { file: "agent/evals/runner.ts", reason: "runs the adapter file that the frozen experiment names" },
];

export const globalExceptions = [
  { file: "domain/workbench/workbench.ts", name: "localStorage", reason: "remembers the drawer state where a window exists" },
  { file: "agent/batch/sticker-review.ts", name: "document", reason: "the function runs inside the Playwright page" },
];

/** Text that names src files: whole files here, string literals only for code. */
export const pathText = {
  folders: ["scripts", "tests"],
  files: ["package.json", "index.html", "src/frontend/features/blog-workspace/model/terminal-context.ts"],
  // Rule data names paths that do not exist yet; the three tests use made-up ones.
  skip: [
    /^scripts\/architecture-/,
    /^tests\/unit\/(?:check-architecture|check-env|ui-inspector)\.test\.ts$/,
  ],
};

/** Relative imports are resolved in these folders, because the root tsconfig does not cover all of them. */
export const resolvedFolders = ["src", "tests", "scripts", "tools", "pipelines"];

/** Files judged at another place while a split is under way: {current: target}. Delete a line with its file. */
export const temporaryPlaces = {};

/** Both rules are on; a failure is fixed in the code, not here. */
export const enforced = { cycles: true, sealed: true };
