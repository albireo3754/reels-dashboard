import {
  getScheduleRunsInput,
  getSchedulesInput,
  runScheduleNowInput,
  setScheduleInput,
} from "../../../domain/scheduler/scheduler";
import { requirePort } from "../api/ports";
import { defineTool, toolGroup } from "../model/tool";

const ids = { id: "schedule" } as const;

export const schedulerGroup = toolGroup({ summary: "Built-in schedules: list, set, run now and run history.", guide: "scheduler" }, {
  reels_get_schedules: defineTool({
    summary: "Built-in schedules, next and last runs.",
    description:
      "Read built-in schedules of the desktop app (definition, next run time, catch-up cursor, runs started today, last run and pending/running runs). Read-only; the app must be running.",
    input: getSchedulesInput,
    readOnly: true,
    cli: { ids },
    run: (ports, input) => requirePort(ports, "scheduler").get(input),
  }),
  reels_set_schedule: defineTool({
    summary: "Create, change, pause or resume a schedule.",
    description:
      "Create or change one built-in schedule by id: name, enabled (false pauses, true resumes and clears pausedReason), cron trigger, catch-up window, limits and the aside action (skill, hostProfile, model, params). A new aside schedule needs action.skill. action.kind 'photos-sync' instead copies recent Photos into app storage daily (docs/photos-sync.md; optional action.since; defaults 20 4 * * *, catch-up 1440 min, timeout 120 min). Aside fields default to 10 18 * * * Asia/Seoul, catch-up 300 min, timeout 45 min. How often it runs is the cron expression alone (limits.maxRunsPerDay is accepted but ignored). A changed trigger restarts catch-up from now. There is no delete; pause instead. The aside executable is never configurable.",
    input: setScheduleInput,
    readOnly: false,
    cli: { ids },
    failure: { list: "get-schedules" },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "scheduler").set(input);
    },
  }),
  reels_run_schedule_now: defineTool({
    summary: "Run one schedule now.",
    description:
      "Queue one manual run of a schedule and tick the scheduler now. There is no daily limit: every request queues a run, so call it only when the user asked for that run. When the schedule's pausedReason starts with blocked: (captcha, restricted, ...), do not run it manually until the cause is fixed. While another run of the schedule is running the queued run ends skipped/already-running. Returns runId; poll reels_get_schedule_runs for the verdict. An aside run acts on the browser profile signed in to the site; never retry an uncertain start.",
    input: runScheduleNowInput,
    readOnly: false,
    effects: { openWorld: true },
    cli: { ids },
    failure: { list: "get-schedule-runs" },
    run: (ports, input) => {
      ports.session.assertWritable();
      return requirePort(ports, "scheduler").runNow(input);
    },
  }),
  reels_get_schedule_runs: defineTool({
    summary: "Run history of the schedules, with reasons.",
    description:
      "Read schedule run history, newest first: trigger (cron/catchup/manual), status (pending/running/ok/partial/failed/blocked/missed/skipped/interrupted), reason code, Aside session id, exit code, the parsed result summary and the run folder with handoff.md and stdout.log. Read-only.",
    input: getScheduleRunsInput,
    readOnly: true,
    cli: { ids },
    run: (ports, input) => requirePort(ports, "scheduler").runs(input),
  }),
});
