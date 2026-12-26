import path from "node:path";
import { installExecutable } from "./children";
import type { ActionHandle, ActionOutcome, ActionRunner } from "../../src/backend/scheduler/scheduler";
import type { RunRow } from "../../src/backend/scheduler/scheduler-store";
import type { Schedule } from "../../src/backend/scheduler/rules";

export function exampleSchedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: "example-loop",
    name: "Example loop",
    enabled: true,
    trigger: { type: "cron", expr: "10 18 * * *", timezone: "Asia/Seoul" },
    misfire: { catchUpWithinMinutes: 300 },
    limits: { timeoutMinutes: 45 },
    action: { kind: "aside", skill: "example-skill", params: { maxAccept: 2, maxVisit: 2, expectedBlogId: "example-blog" } },
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

export interface FakeHandle {
  run: RunRow;
  finish(outcome: ActionOutcome): void;
  stopped: boolean;
  finished: boolean;
}

export class FakeRunner implements ActionRunner {
  starts: RunRow[] = [];
  stoppedSessions: string[] = [];
  orphans: { pid: number; sessionId: string | null }[] = [];
  handles: FakeHandle[] = [];
  constructor(public finishAtOnceWith?: (run: RunRow) => ActionOutcome) {}
  async start(context: { run: RunRow; onSession(id: string): void }): Promise<ActionHandle> {
    this.starts.push(context.run);
    let resolve!: (outcome: ActionOutcome) => void;
    const done = new Promise<ActionOutcome>((r) => (resolve = r));
    const entry: FakeHandle = {
      run: context.run,
      stopped: false,
      finished: false,
      finish: (outcome) => {
        entry.finished = true;
        resolve(outcome);
      },
    };
    this.handles.push(entry);
    context.onSession(`Sess${this.starts.length}`);
    if (this.finishAtOnceWith) entry.finish(this.finishAtOnceWith(context.run));
    return {
      done,
      stop: async () => {
        entry.stopped = true;
        entry.finish({ status: "failed", reason: "exit", exitCode: null, signal: "SIGTERM" });
      },
    };
  }
  async stopSession(id: string) {
    this.stoppedSessions.push(id);
  }
  async stopOrphan(pid: number, sessionId: string | null) {
    this.orphans.push({ pid, sessionId });
  }
}

export const writeFakeAside = (dir: string) =>
  installExecutable("fake-aside", path.join(dir, "aside"));
