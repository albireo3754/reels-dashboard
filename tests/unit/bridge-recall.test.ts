import assert from "node:assert/strict";
import test from "node:test";
import { realpath, mkdtemp, readFile, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readRecall,
  appendRecall,
} from "../../src/backend/workflow/markdown-recall";
import type { WorkflowRun } from "../../src/domain/workflow/workflow";
// @ts-expect-error plain JS bridge
import { createRecallBoard, createRecallSync } from "../../scripts/mobile-briefing/recall-sync.mjs";
test("phone notes append once even after local edit and lost acknowledgement", async (t) => {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), "brief-recall-")));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, "drafts"));
  await mkdir(join(workspace, "context"));
  const note = join(workspace, "context/recall.md");
  await writeFile(note, "기존 메모");
  await writeFile(
    join(workspace, "drafts/long.markup.md"),
    "# 제목\n\n본문\n\n---\n\n비공개 메모",
  );
  const run = { workspace, trackedFiles: [] } as unknown as WorkflowRun;
  let remote: any = null,
    lose = false;
  const sync = createRecallSync({
    target: { runId: "a", taskId: "a:1", projectId: "b" },
    workflow: (a: string, k: any) =>
      a === "recall-read" ? readRecall(run) : appendRecall(run, k),
    request: async (p: string, opt: any) => {
      if (!opt) return Response.json(remote, { headers: { etag: '"abc"' } });
      if (p.endsWith("/draft")) {
        assert.ok(!opt.body.includes("비공개"));
        return;
      }
      if (lose) throw Error("offline");
      remote = JSON.parse(opt.body);
    },
  });
  await sync();
  remote.pending = { id: "1", text: "직원분이 알려주셨어요" };
  await writeFile(note, "기존 메모\n\nMac 편집");
  lose = true;
  await assert.rejects(sync);
  lose = false;
  await sync();
  await sync();
  assert.equal(remote.ack, "1");
  assert.equal(remote.text, await readFile(note, "utf8"));
  assert.equal(remote.text, "기존 메모\n\nMac 편집\n\n직원분이 알려주셨어요");
});

test("every waiting recall run goes up, and one that left the step is removed unless it holds a note", async () => {
  const remote = new Map<string, any>();
  const drafts: string[] = [];
  let runs = [
    { runId: "run-a", projectId: "a", task: { taskId: "run-a:1" } },
    { runId: "run-b", projectId: "b", task: { taskId: "run-b:2" } },
  ];
  const tick = createRecallBoard({
    choose: (list: any[]) => list,
    workflow: async (action: string, input: any) =>
      action === "list"
        ? { runs }
        : { draft: "# " + input.runId + "\n\n본문", text: "", revision: "r", noteLength: 0 },
    request: async (p: string, opt: any) => {
      const id = p.split("/")[4];
      if (!id) return Response.json({ items: [...remote].map(([key, state]) => ({ id: key, pending: !!state.pending })) });
      if (!opt) return Response.json(remote.get(id) ?? null, remote.has(id) ? { headers: { etag: '"e"' } } : {});
      if (opt.method === "DELETE") remote.delete(id);
      else if (p.endsWith("/draft")) drafts.push(id);
      else remote.set(id, JSON.parse(opt.body));
    },
  });
  await tick();
  assert.deepEqual([...remote.keys()], ["run-a", "run-b"]);
  assert.deepEqual(drafts, ["run-a", "run-b"]);
  assert.equal(remote.get("run-b").title, "run-b");
  assert.equal(remote.get("run-b").projectId, "b");
  await tick();
  assert.deepEqual(drafts, ["run-a", "run-b"], "an unchanged draft is not sent again");
  // run-a was submitted on the Mac; run-b left too but the phone still holds a note for it.
  runs = [];
  remote.get("run-b").pending = { id: "1", text: "남은 메모" };
  await tick();
  assert.deepEqual([...remote.keys()], ["run-b"]);
});
