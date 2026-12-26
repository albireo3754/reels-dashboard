import { createAgentDispatch, type AgentPorts, type ToolName } from "../../src/agent/tools";
import { stateRead } from "../../src/agent/cli/call-guidance";
import { guardedDispatch } from "../../src/agent/mcp/http";
import { KeyedLock } from "../../src/middleware/agent/locks";
import { defaultEditSettings } from "../../src/domain/editing/editor";

/**
 * connected: every port. dirty: unsaved UI edits. busy: the editor works on something. unmigrated: no unified store
 * yet, so there are no run records. bare: required ports only.
 */
export const scenarios = ["connected", "dirty", "busy", "unmigrated", "bare"] as const;
export type Scenario = (typeof scenarios)[number];
/** The port calls in order, then what the agent got. */
export type Outcome = { calls: unknown[][]; result?: unknown; error?: string };
export type ToolCase = { tool: ToolName; input: Record<string, unknown> };
/** What one input does. A scenario that ends like `connected` is left out. */
export type ToolBehaviour = {
  /** Lock the MCP endpoint queues the call on. */
  lock: string | null;
  /** The command that shows what the call left behind; null when the tool declares none. */
  read: string | null;
  connected: Outcome;
} & Partial<Record<Exclude<Scenario, "connected">, Outcome>>;

const revision = "2026-10-27T00:00:00.000Z";
const optionalPorts = [
  "edits", "youtubeMetrics", "instagramInsights", "planning", "coverPreferences", "clipUpload", "gif", "slowmo",
  "downloads", "icloud", "forms", "inputForms", "blog", "blogComments", "scheduler", "transcription",
  "analysisSelection", "analysis", "photosCatalog", "photosSync",
];
const optionalMethods = [
  "merge", "linkEdit", "listEdits", "scanOrphanEdits", "setPublication", "setSourceBoard", "setPitches",
  "decidePitch", "importPhotosBundle",
];

function photosReply(method: string) {
  const group = { id: "g1", localDate: "2026-01-15" };
  if (method === "sync") return { indexRunID: "run-1" };
  if (method === "groups.list") return { indexRunID: "run-1", groups: [group] };
  if (method === "groups.show")
    return { indexRunID: "run-1", group, assets: [{ id: "a1", mediaKind: "video", durationSeconds: 100 }] };
  return { reply: "photos" };
}

/** Ports that write down each call and answer with fixed data. */
function recordingPorts(scenario: Scenario, calls: unknown[][]) {
  const bare = scenario === "bare";
  const replies: Record<string, (...args: any[]) => unknown> = {
    "editor.load": (id) => ({
      schemaVersion: 1,
      id,
      updatedAt: revision,
      source: { id: "source", name: "synthetic.mp4", duration: 10 },
      settings: defaultEditSettings(10),
    }),
    "editor.list": () => [],
    "editor.activeJobs": () => [],
    "slowmo.list": () => [],
    "editor.job": (id) => ({ id, state: "running" }),
    "downloads.list": () => ({ jobs: [], copies: [] }),
    "icloud.list": () => [],
    "forms.request": (action) => (action === "list" ? { runs: [] } : { reply: "forms.request" }),
    "planning.get": () => ({ schemaVersion: 1, updatedAt: revision }),
    "content.get": (id) => ({ id }),
  };
  /** Synchronous in the real port, so its reply is not a promise. */
  const direct = new Set(["editor.activeJobs", "slowmo.list"]);
  const port = (name: string, fixed: Record<string, unknown> = {}) =>
    new Proxy(fixed, {
      get(target, key) {
        const method = String(key);
        if (method in target) return target[method];
        if (bare && optionalMethods.includes(method)) return undefined;
        const path = `${name}.${method}`;
        return (...args: unknown[]) => {
          calls.push([path, ...args]);
          const reply = replies[path]?.(...args) ?? { reply: path };
          return direct.has(path) ? reply : Promise.resolve(reply);
        };
      },
    });
  const single = (name: string, reply: (...args: any[]) => unknown) => async (...args: unknown[]) => {
    calls.push([name, ...args]);
    return reply(...args);
  };
  const ports: Record<string, unknown> = {
    editor: port("editor", { busy: scenario === "busy" }),
    session: {
      context: { projectId: null },
      assertWritable: (...args: unknown[]) => {
        calls.push(["session.assertWritable", ...args]);
        if (scenario === "dirty") throw new Error("EDITOR_BUSY: unsaved");
      },
    },
    dashboard: single("dashboard", () => ({
      schemaVersion: 1,
      updatedAt: revision,
      projects: [{
        id: "sample", title: "Sample", date: "2026-01-01", stage: "editing", nextAction: "", publicURL: "", shared: false,
      }],
    })),
    content: port("content"),
    preview: single("preview", () => ({ image: "data:image/png;base64,AA==", manifest: {} })),
    open: (project: { id: string }) => void calls.push(["open", project.id]),
    photos: single("photos", photosReply),
  };
  if (!bare) {
    for (const name of optionalPorts) ports[name] = port(name);
    ports.publishInstagram = single("publishInstagram", () => ({ reply: "publishInstagram" }));
    ports.latestInstagramSnapshot = single("latestInstagramSnapshot", () => null);
    ports.runRecords = single("runRecords", () => scenario === "unmigrated" ? undefined : [{
      runId: "run", projectId: "sample", channel: "blog", origin: "runtime", title: "Run", definition: "builtin:blog",
      definitionId: "blog", definitionTitle: "Blog", status: "waiting", stage: "draft", stepId: "draft", stepTitle: "Draft",
      waitingOn: "task", blockedReason: null, workspace: "/workspace", createdAt: revision, updatedAt: revision,
    }]);
  }
  return ports as unknown as AgentPorts;
}

const plain = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

async function outcome({ tool, input }: ToolCase, scenario: Scenario): Promise<Outcome> {
  const calls: unknown[][] = [];
  const dispatch = createAgentDispatch(recordingPorts(scenario, calls));
  try {
    const result = plain(await dispatch(tool, input));
    return { calls: plain(calls), ...(result === undefined ? {} : { result }) };
  } catch (error) {
    return { calls: plain(calls), error: (error as Error).message };
  }
}

/** Runs one tool call in every scenario. The clock must be fixed by the caller. */
export async function replay(one: ToolCase): Promise<ToolBehaviour> {
  const connected = await outcome(one, "connected");
  const others: Partial<Record<Scenario, Outcome>> = {};
  for (const scenario of scenarios.slice(1)) {
    const other = await outcome(one, scenario);
    if (JSON.stringify(other) !== JSON.stringify(connected)) others[scenario] = other;
  }
  let lock: string | null = null;
  class Spy extends KeyedLock {
    override run<T>(key: string, fn: () => Promise<T>) {
      lock = key;
      return super.run(key, fn);
    }
  }
  await guardedDispatch(async () => null, { locks: new Spy() })(one.tool, one.input);
  return { lock, read: stateRead(one.tool, one.input) ?? null, connected, ...others };
}
