import { test } from "node:test";
import assert from "node:assert/strict";
import type { Project } from "../../src/domain/content/project";
import type { ProjectProgress } from "../../src/domain/content/project-progress";
import { agoLabel, selectNowMaking } from "../../src/frontend/features/content-board/model/now-making";

const now = new Date("2026-11-30T12:00:00+09:00");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const base = (p: Partial<Project> & Pick<Project, "id" | "stage">): Project => ({
  title: p.id, date: "2026-11-01", nextAction: "", publicURL: "", shared: false, ...p,
});
const withEdits = (...ids: string[]): Project["production"] => ({
  schemaVersion: 1, edits: ids.map((id) => ({ kind: "video" as const, id })), mergedIds: [], exports: [],
});

test("recently edited reels come first; placeholders, operations, finished and stale cards stay out", () => {
  const projects: Project[] = [
    base({ id: "content:matsuri", stage: "review", production: withEdits(uuid(1), uuid(2)) }),
    base({ id: "content:sukseongdo", stage: "review", production: withEdits(uuid(3)) }),
    base({ id: "content:old", stage: "editing", production: withEdits(uuid(4)) }),
    base({ id: "capture:2026-11-29", stage: "captured", production: withEdits(uuid(5)) }),
    base({ id: "op:queue", kind: "operation", stage: "editing", production: withEdits(uuid(6)) }),
    base({ id: "content:done", stage: "done", production: withEdits(uuid(7)) }),
    base({ id: "content:no-activity", stage: "editing" }),
  ];
  const edits = [
    { id: uuid(1), name: "a", updatedAt: hoursAgo(30) },
    { id: uuid(2), name: "b", updatedAt: hoursAgo(2) },
    { id: uuid(3), name: "c", updatedAt: hoursAgo(5) },
    { id: uuid(4), name: "d", updatedAt: hoursAgo(80) },
    { id: uuid(5), name: "e", updatedAt: hoursAgo(1) },
    { id: uuid(6), name: "f", updatedAt: hoursAgo(1) },
    { id: uuid(7), name: "g", updatedAt: hoursAgo(1) },
  ];
  const items = selectNowMaking({ projects, edits, now });
  assert.deepEqual(items.map((i) => i.project.id), ["content:matsuri", "content:sukseongdo"]);
  assert.equal(items[0].lastActivity, hoursAgo(2));
  assert.deepEqual(items[0].outputs, ["릴스"]);
  assert.equal(items[0].state.needsUserReview, true);
});

test("planned channels name the output, and a workflow step or export counts as activity", () => {
  const projects: Project[] = [
    base({ id: "content:blog", stage: "editing", publications: [{ channel: "blog", status: "planned", url: "" }] }),
    base({
      id: "content:clip", stage: "idea",
      publications: [{ channel: "naver-clip", status: "planned", url: "" }],
      production: { schemaVersion: 1, edits: [{ kind: "video", id: uuid(9) }], mergedIds: [], exports: [{ id: uuid(10), edit: { kind: "video", id: uuid(9) }, path: "/tmp/x.mov", role: "draft", recordedAt: hoursAgo(10) }] },
    }),
    base({ id: "content:scheduled", stage: "review", publications: [{ channel: "instagram", status: "scheduled", url: "", scheduledAt: hoursAgo(-5) }], production: withEdits(uuid(11)) }),
  ];
  const progress = new Map([["content:blog", { projectId: "content:blog", updatedAt: hoursAgo(1), openRuns: 1, summary: "블로그 · 검토 대기" } as ProjectProgress]]);
  const items = selectNowMaking({ projects, edits: [{ id: uuid(11), name: "s", updatedAt: hoursAgo(1) }], progress, now });
  assert.deepEqual(items.map((i) => [i.project.id, i.outputs]), [["content:blog", ["블로그"]], ["content:clip", ["네이버클립"]]]);
  assert.equal(items[0].progress?.summary, "블로그 · 검토 대기");
});

test("legacy cards whose id is the edit id and the limit", () => {
  const projects = [1, 2, 3, 4, 5].map((n) => base({ id: uuid(n), stage: "editing" }));
  const edits = [1, 2, 3, 4, 5].map((n) => ({ id: uuid(n), name: String(n), updatedAt: hoursAgo(n) }));
  assert.deepEqual(selectNowMaking({ projects, edits, now }).map((i) => i.project.id), [uuid(1), uuid(2), uuid(3), uuid(4)]);
});

test("relative time label", () => {
  assert.equal(agoLabel(now.toISOString(), now), "방금");
  assert.equal(agoLabel(hoursAgo(0.5), now), "30분 전");
  assert.equal(agoLabel(hoursAgo(5), now), "5시간 전");
  assert.equal(agoLabel(hoursAgo(30), now), "어제");
  assert.equal(agoLabel(hoursAgo(60), now), "2일 전");
});
