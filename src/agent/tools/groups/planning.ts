import { z } from "zod";
import { planningUpdateSchema } from "../../../domain/planning/planning";
import { weeklyGoalsView } from "../../../domain/planning/weekly-goals";
import { requirePort } from "../api/ports";
import { queueSignals } from "../api/run-progress";
import { defineTool, toolGroup } from "../model/tool";

export const planningGroup = toolGroup({ summary: "Calendar and Linear snapshots, weekly goals, posting queue (blog and video).", guide: "content" }, {
  reels_get_planning: defineTool({
    summary: "Saved calendar and Linear snapshot, revision.",
    description:
      "Read the private calendar/Linear import snapshot and revision. This does not query providers. No credentials or private planning data enter shared snapshots.",
    input: z.strictObject({}),
    readOnly: true,
    run: (ports) => requirePort(ports, "planning").get(),
  }),
  reels_get_weekly_goals: defineTool({
    summary: "Weekly posting goals and two-week queue.",
    description:
      "Read this week's and next week's posting goal per channel (blog, Naver Clip, Reels, Shorts: published, booked, remaining, candidates in work order) and the two-week posting queue for every goal channel, blog included (booked/cap = 2x weekly target, open slots, suggested days for reviewed blog drafts and finished videos, bookings past 14 days). Read-only: it never books or posts; after booking on the channel, record the project's publication as scheduled.",
    input: z.strictObject({}),
    readOnly: true,
    run: async (ports) =>
      weeklyGoalsView(
        await requirePort(ports, "planning").get(),
        (await ports.dashboard()).projects,
        new Date(),
        await queueSignals(ports),
      ),
  }),
  reels_sync_planning: defineTool({
    summary: "Import calendar or Linear items, set goals.",
    description:
      "Import confirmed Google Calendar events or Linear issues after querying connected providers, or change weekly goal settings: weeklyTargets per channel and weekStartsOn (first day of the goal week, 0 = Sunday … 6 = Saturday; omitted keeps it). Use get_planning.updatedAt. Each supplied provider replaces its complete bounded snapshot; omitted provider is preserved. Report source syncedAt and window honestly. Does not create/update external events, issues or social posts.",
    input: planningUpdateSchema,
    readOnly: false,
    effects: { openWorld: true },
    cli: {
      sample: { weeklyTargets: `'{"blog":2,"naver-clip":3,"instagram":2,"youtube":1}'` },
      // The Naver Clip target alone, from before each channel had one.
      replacedBy: { weeklyTarget: "weeklyTargets" },
    },
    failure: {
      state: { command: "get-planning" },
      revision: { command: "get-planning", field: "updatedAt" },
    },
    run: (ports, input) => requirePort(ports, "planning").update(input),
  }),
});
