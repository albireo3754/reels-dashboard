import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { stringify } from "yaml";
import { largeOutput } from "../../src/agent/cli/large-output";
import { run } from "../../src/agent/cli/run";
import { workflow } from "../../src/agent/cli/workflow-command";
import { agentWorkflowActions } from "../../src/agent/workflow/actions";
import { LocalStore } from "../../src/backend/storage/local-store";
import { isReadOnlyWorkflowAction } from "../../src/domain/workflow/workflow";
import { startWorkflowServer } from "../../src/middleware/workflow-http/server";

const someRun = "11111111-1111-4111-8111-111111111111";

const profileWithoutApp = "/nonexistent/reels";

async function reels(url: string, args: string[], input?: unknown) {
  let stdout = "";
  const code = await run(["workflow", ...args], {
    stdin: () => Readable.from(input === undefined ? [] : [typeof input === "string" ? input : JSON.stringify(input)]),
    stdout: (text) => (stdout += text),
    stderr: () => {},
    env: { REELS_USER_DATA: profileWithoutApp, REELS_WORKFLOW_URL: url },
    cwd: () => "/nonexistent",
  });
  assert.match(stdout, /^\{.*\}\n$/, "one line of JSON");
  const document = JSON.parse(stdout);
  assert.equal(document.ok, code === 0);
  return { code, data: document.data, error: document.error, warnings: document.warnings };
}

const step = (id: string, kind: string, outputs: string[], on: object, instruction = "Synthetic work") => ({
  id, title: id, kind, instruction, inputs: [], outputs, completion: ["It exists"], on,
});
const definition = (instruction?: string) => ({
  version: 1, id: "fixture", title: "Fixture", entry: "write",
  steps: [
    step("write", "task", ["draft.md"], { done: "check" }, instruction),
    step("check", "review", ["review-{attempt}.md"], { pass: "$complete", revise: "write" }),
  ],
});

async function fixture(t: TestContext, options: Partial<Parameters<typeof startWorkflowServer>[0]> = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "reels-workflow-cli-")));
  const workspace = path.join(root, "content");
  await mkdir(workspace);
  await writeFile(path.join(workspace, "source.md"), "Synthetic facts");
  await writeFile(path.join(workspace, "workflow.yaml"), stringify(definition()));
  const server = await startWorkflowServer({ root: path.join(root, "db"), port: 0, sdkEnv: {}, ...options });
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const input = { title: "Synthetic run", projectId: "content:a", workspace, instructions: "Synthetic", trackedFiles: ["source.md"] };
  return { root, workspace, url: server.url, input, yaml: { ...input, definitionFile: "workflow.yaml" } };
}

async function scriptedServer(t: TestContext, answer: (respond: (status: number, body: string) => void, drop: () => void) => void) {
  const seen: string[] = [];
  const server = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    request.resume().on("end", () =>
      answer(
        (status, body) => response.writeHead(status, { "Content-Type": "application/json" }).end(body),
        () => response.destroy(),
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { seen, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

test("reels workflow has the actions of the workflow MCP tools, and says which only read", () => {
  assert.deepEqual(Object.keys(workflow.actions).sort(), agentWorkflowActions.map(([name]) => name).sort());
  for (const [name] of agentWorkflowActions) {
    const reads = isReadOnlyWorkflowAction(name) || ["validate-definition", "recall-read", "experience-media"].includes(name);
    assert.equal(workflow.actions[name].readOnly, reads, name);
  }
});

test("a run is checked, created, found, read and submitted from a shell", async (t) => {
  const { root, workspace, url, yaml } = await fixture(t);
  assert.deepEqual((await reels(url, ["list"])).data, { total: 0, nextOffset: null, runs: [] });
  const checked = await reels(url, ["validate-definition", "--input", JSON.stringify({ workspace, definitionFile: "workflow.yaml" })]);
  assert.equal(checked.data.definition.id, "fixture");

  const created = await reels(url, ["create", "--input", "-"], yaml);
  assert.equal(created.code, 0, JSON.stringify(created.error));
  const { runId } = created.data;
  await reels(url, ["create", "--input", "-"], { ...yaml, title: "Another", projectId: "content:b" });

  const listed = await reels(url, ["list", "--project-id", "content:a"]);
  assert.deepEqual(listed.data, {
    total: 1,
    nextOffset: null,
    runs: [{ runId, title: "Synthetic run", projectId: "content:a", workspace, status: "waiting", definition: "fixture", step: "write" }],
  });
  const second = await reels(url, ["list", "--limit", "1", "--offset", "1"]);
  assert.deepEqual([second.data.total, second.data.nextOffset, second.data.runs[0].runId], [2, null, runId]);
  assert.equal((await reels(url, ["list", "--limit", "1"])).data.nextOffset, 1);
  const full = await reels(url, ["list", "--project-id", "content:a", "--view", "full"]);
  assert.equal(full.data.runs[0].definition.definition.id, "fixture");

  const byPositionalRunId = await reels(url, ["get", runId]);
  assert.equal(byPositionalRunId.data.runId, runId);
  const context = (await reels(url, ["context", runId])).data;
  assert.deepEqual(context.submit.outcomes, ["done", "blocked", "cancel"]);

  await writeFile(path.join(workspace, "draft.md"), "Synthetic draft");
  const result = { runId, taskId: context.submit.taskId, outcome: "done", summary: "Written", evidence: ["draft.md"] };
  const file = path.join(root, "result.json");
  await writeFile(file, JSON.stringify(result));
  const submitted = await reels(url, ["submit", "--input-file", file]);
  assert.equal(submitted.data.stepId, "check", JSON.stringify(submitted.error));
  assert.ok((await reels(url, ["list", "--project-id", "content:a"])).data.runs[0].lastResultAt);

  const resentAfterLostAnswer = await reels(url, ["submit", "--input-file", file]);
  assert.partialDeepStrictEqual(resentAfterLostAnswer, { code: 5, error: { code: "STALE_TASK", retry: "no", writeOutcome: "applied", next: [`reels workflow context ${runId}`] } });
  const stale = await reels(url, ["submit", "--input", JSON.stringify({ ...result, outcome: "blocked" })]);
  assert.partialDeepStrictEqual(stale, { code: 5, error: { code: "STALE_TASK", retry: "refresh_first", writeOutcome: "not_applied", next: [`reels workflow context ${runId}`] } });
  assert.match(stale.error.hint, /submit\.taskId/);

  const { taskId } = submitted.data.task;
  const review = { runId, taskId, outcome: "pass", summary: "Read", evidence: ["draft.md"] };
  const refused = await reels(url, ["submit", "--input", "-"], review);
  assert.partialDeepStrictEqual(refused, { code: 4, error: { code: "TOOL_ERROR", retry: "inspect_first", writeOutcome: "unknown", next: [`reels workflow context ${runId}`] } });
  const restarted = await reels(url, ["restart", runId]);
  assert.notEqual(restarted.data.task.taskId, taskId);
});

test("a run too long to read at once names its context", async (t) => {
  const { workspace, url, yaml } = await fixture(t);
  await writeFile(path.join(workspace, "workflow.yaml"), stringify(definition("Synthetic. ".repeat(800))));
  const created = await reels(url, ["create", "--input", "-"], yaml);
  assert.ok(JSON.stringify(created.data).length > largeOutput);
  assert.equal(created.warnings[0].use, `reels workflow context ${created.data.runId}`);
  assert.equal((await reels(url, ["context", created.data.runId])).warnings, undefined);
});

test("a run belongs to a card, and an id that names nothing leads to the real ones", async (t) => {
  const profile = await mkdtemp(path.join(tmpdir(), "reels-workflow-profile-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  await new LocalStore(profile).initialize();
  const { url, input } = await fixture(t, { profile });
  const cards = ["reels list-projects --view summary"];
  const { projectId: _, ...homeless } = input;
  assert.partialDeepStrictEqual(await reels(url, ["create", "--input", "-"], homeless), {
    code: 2, error: { code: "PROJECT_REQUIRED", retry: "fix_input", writeOutcome: "not_applied", next: cards },
  });
  assert.partialDeepStrictEqual(await reels(url, ["create", "--input", "-"], input), {
    code: 4, error: { code: "PROJECT_NOT_FOUND", retry: "fix_input", writeOutcome: "not_applied", next: cards },
  });
  await new LocalStore(profile).update((d) => {
    d.projects.push({ id: String(input.projectId), title: "Synthetic", date: "2026-12-01", stage: "idea", nextAction: "", publicURL: "", shared: false });
    return d;
  });
  assert.partialDeepStrictEqual(await reels(url, ["create", "--input", "-"], input), {
    code: 2, error: { code: "TARGET_REQUIRED", retry: "fix_input", writeOutcome: "not_applied" },
  });
  for (const [action, code, writeOutcome] of [["context", "RUN_NOT_FOUND", "none"], ["restart", "RUN_NOT_FOUND", "not_applied"], ["job", "JOB_NOT_FOUND", "none"], ["stop", "JOB_NOT_FOUND", "not_applied"]])
    assert.partialDeepStrictEqual(await reels(url, [action, someRun]), {
      code: 4, error: { code, retry: "fix_input", writeOutcome, next: ["reels workflow list"] },
    }, action);
  assert.equal((await reels(url, ["list"])).data.total, 0);
});

test("a mistake in the call sends nothing", async (t) => {
  const { url, seen } = await scriptedServer(t, (respond) => respond(200, "{}"));
  const refusals: [string[], string, RegExp][] = [
    [["get", "content:a"], "INVALID_INPUT", /^runId: /],
    [["get"], "USAGE", /<runId>/],
    [["submit"], "USAGE", /--input/],
    [["submit", "--input", "{}", "--input-file", "/abs/a.json"], "USAGE", /once/],
    [["submit", "--input", JSON.stringify({ runId: someRun })], "INVALID_INPUT", /^taskId: required \(\+2 more\)$/],
    [["submit", "--input", "/abs/result.json"], "INVALID_JSON", /not valid JSON/],
    [["create", "--input", JSON.stringify({ definition: "blog" })], "INVALID_INPUT", /./],
    [["list", "--limit", "0"], "USAGE", /--limit/],
    [["list", "--view", "all"], "USAGE", /summary or full/],
    [["experience-media", "--input", "{}", "--out", "/nonexistent/folder/a.png"], "USAGE", /parent folder/],
    [["experience-media", "--input", "{}"], "USAGE", /--out/],
  ];
  for (const [args, code, message] of refusals) {
    const { code: exit, error } = await reels(url, args);
    assert.deepEqual([exit, error.code, error.retry], [2, code, "fix_input"], args.join(" "));
    assert.match(error.message, message);
    assert.match(error.usage ?? error.hint, /reels workflow|--input-file/, args.join(" "));
  }
  assert.deepEqual((await reels(url, ["get", "content:a"])).error.next, ["reels workflow list"]);
  assert.deepEqual(seen, []);
  for (const address of ["https://example.com", "http://localhost:4318", "4318"])
    assert.partialDeepStrictEqual(await reels(address, ["restart", someRun]), { code: 2, error: { code: "USAGE", writeOutcome: "not_applied" } });
});

test("without a server a call says so, and that nothing was sent", async () => {
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(closed.address() as { port: number }).port}`;
  await new Promise((resolve) => closed.close(resolve));
  for (const [args, writeOutcome] of [[["list"], "none"], [["restart", someRun], "not_applied"]] as const) {
    const { code, error } = await reels(url, [...args]);
    assert.partialDeepStrictEqual(error, { code: "WORKFLOW_OFFLINE", retry: "safe", writeOutcome, next: ["reels status"] });
    assert.equal(code, 3);
    assert.ok(error.message.includes(url));
    assert.match(error.hint, /npm run start:server/);
  }
});

test("a request without an answer is read back before it is repeated", async (t) => {
  const { url, seen } = await scriptedServer(t, (_respond, drop) => drop());
  const context = `reels workflow context ${someRun}`;
  const task = { runId: someRun, taskId: "t" };
  const recall = `reels workflow recall-read --input '${JSON.stringify(task)}'`;
  const create = { title: "a", workspace: "/abs", instructions: "a", trackedFiles: ["a"] };
  const writes: [string, unknown, string][] = [
    ["create", create, "reels workflow list"],
    ["create", { ...create, projectId: "content:a" }, "reels workflow list --project-id content:a"],
    ["submit", { ...task, outcome: "done", summary: "a" }, context],
    ["execute", task, context],
    ["recall-append", { ...task, noteLength: 0, text: "a", revision: "0".repeat(64) }, recall],
  ];
  for (const [action, input, next] of writes) {
    const { code, error } = await reels(url, [action, "--input", "-"], input);
    assert.partialDeepStrictEqual(error, { code: "CONNECTION_LOST", retry: "inspect_first", writeOutcome: "unknown", next: [next] }, action);
    assert.equal(code, 7);
  }
  assert.deepEqual((await reels(url, ["stop", someRun])).error.next, [`reels workflow job ${someRun}`]);
  assert.equal(seen.length, writes.length + 1, "each was sent once");
  assert.partialDeepStrictEqual(await reels(url, ["context", someRun]), { code: 7, error: { retry: "safe", writeOutcome: "none" } });
  const page = await scriptedServer(t, (respond) => respond(200, "<html>"));
  assert.equal((await reels(page.url, ["list"])).error.code, "RESPONSE_INVALID");
  const other = await scriptedServer(t, (respond) => respond(200, "{}"));
  assert.equal((await reels(other.url, ["list"])).error.code, "RESPONSE_INVALID");
});

test("a refusal says that nothing changed only where the server checks before it writes", async (t) => {
  let message = "";
  const { url } = await scriptedServer(t, (respond) => respond(message === "Unknown workflow action" ? 404 : 400, JSON.stringify({ error: message })));
  const task = { runId: someRun, taskId: "t" };
  const submit = ["submit", "--input", JSON.stringify({ ...task, outcome: "done", summary: "a" })];
  const save = ["experience-save", "--input", JSON.stringify({ ...task, expectedRevision: 0, answers: [], submit: true })];
  type Answer = [string[], string, number, string, string];
  const submitFailedAfterRecordingResult: Answer[] = [
    [submit, "MEDIA_PREVIEW: x", 4, "inspect_first", "unknown"],
    [submit, "ENOENT: no such file", 4, "inspect_first", "unknown"],
  ];
  const saveFailedAfterStoringAnswers: Answer[] = [
    [save, "STALE_INPUT: x", 4, "inspect_first", "unknown"],
    [save, "MISSING_OUTPUT: x", 4, "inspect_first", "unknown"],
  ];
  const answers: Answer[] = [
    [submit, "STALE_INPUT: x", 5, "refresh_first", "not_applied"],
    [submit, "SDK_BUSY: x", 6, "wait", "not_applied"],
    [submit, "MISSING_OUTPUT: x", 2, "fix_input", "not_applied"],
    [submit, "USER_INPUT_REQUIRED: x", 4, "no", "not_applied"],
    ...submitFailedAfterRecordingResult,
    [save, "STALE_FORM: x", 5, "refresh_first", "not_applied"],
    ...saveFailedAfterStoringAnswers,
    [submit, "Unknown workflow action", 4, "no", "not_applied"],
  ];
  for (const [args, text, exit, retry, writeOutcome] of answers) {
    message = text;
    const { code, error } = await reels(url, args);
    assert.deepEqual([code, error.retry, error.writeOutcome], [exit, retry, writeOutcome], `${args[0]}: ${text}`);
    if (writeOutcome === "unknown") assert.deepEqual(error.next, [`reels workflow context ${someRun}`], text);
  }
});

test("the form of a run is answered and its images are saved as files", async (t) => {
  const { root, workspace, url, input } = await fixture(t);
  const image = Buffer.from("iVBORw0KGgo=", "base64");
  await writeFile(path.join(workspace, "a.png"), image);
  const question = { id: "q1", section: "a", prompt: "a", images: [{ path: "a.png", caption: "a" }] };
  await writeFile(path.join(workspace, "experience-form.json"), JSON.stringify({ version: 1, title: "a", introduction: "", facts: [], questions: [question] }));
  const { data } = await reels(url, ["create", "--input", "-"], { ...input, collectExperience: true });
  const { runId } = data;
  const prepared = await reels(url, ["submit", "--input", "-"], { runId, taskId: data.task.taskId, outcome: "done", summary: "a", evidence: ["experience-form.json"] });
  const { taskId } = prepared.data.task;
  const skipped = await reels(url, ["submit", "--input", "-"], { runId, taskId, outcome: "done", summary: "a", evidence: ["source.md"] });
  assert.partialDeepStrictEqual(skipped, { code: 4, error: { code: "USER_INPUT_REQUIRED", retry: "no", writeOutcome: "not_applied" } });

  const out = path.join(root, "question.png");
  const saved = await reels(url, ["experience-media", "--input", JSON.stringify({ runId, questionId: "q1", imageIndex: 0 }), "--out", out]);
  assert.deepEqual(saved.data, { image: { path: out, mimeType: "image/png", bytes: image.length } });
  assert.deepEqual(await readFile(out), image);

  const answer = { runId, taskId, expectedRevision: 0, answers: [{ questionId: "q1", status: "answered", text: "Synthetic" }] };
  assert.equal((await reels(url, ["experience-save", "--input", "-"], answer)).data.experience.revision, 1);
  const stale = await reels(url, ["experience-save", "--input", "-"], answer);
  assert.partialDeepStrictEqual(stale, { code: 5, error: { code: "STALE_FORM", writeOutcome: "not_applied", next: [`reels workflow context ${runId}`] } });
  assert.match(stale.error.hint, /form-get --form-id/);
});

test("a Codex job started from a shell can be found again, read and stopped", async (t) => {
  const { url, input } = await fixture(t, {
    sdkFactory: () => ({
      startThread: () => ({
        runStreamed: async (_prompt, { signal }) => ({
          events: (async function* () {
            await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
          })() as never,
        }),
      }),
    }),
  });
  const { data } = await reels(url, ["create", "--input", "-"], input);
  const task = { runId: data.runId, taskId: data.task.taskId };
  const job = (await reels(url, ["execute", "--input", "-"], task)).data;
  assert.equal(job.status, "running");
  assert.equal((await reels(url, ["list"])).data.runs[0].runningJobId, job.id);
  assert.equal((await reels(url, ["job", job.id])).data.status, "running");
  const busy = await reels(url, ["restart", data.runId]);
  assert.partialDeepStrictEqual(busy, { code: 6, error: { code: "SDK_BUSY", retry: "wait", writeOutcome: "not_applied", next: ["reels workflow list"] } });
  assert.equal((await reels(url, ["stop", job.id])).data.status, "cancelled");
  assert.equal((await reels(url, ["list"])).data.runs[0].runningJobId, undefined);
});

test("the server's own address is all that REELS_WORKFLOW_URL selects", async (t) => {
  const { root, url } = await fixture(t);
  const { data } = await reels(url, ["capabilities"]);
  assert.equal(data.server.root, path.join(root, "db"));
  assert.ok(!existsSync("/nonexistent/reels"));
});
