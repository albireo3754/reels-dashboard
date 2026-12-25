import { resolveProjectState, type ProjectState } from "../../packages/briefing/model";
export { projectStates, projectStateLabels, isActiveState, compareProductionPriority, type ProjectState } from "../../packages/briefing/model";
import type { Project, Stage } from "../domain/content/project";
import type { Publication, PublicationChannel } from "./publications";

/**
 * The one reading of where a project stands. Every consumer (board, totals, autopilot,
 * CLI/MCP output, derived reports) asks this instead of looking at `stage` alone.
 *
 * - `complete`: nothing left to do. Either work is marked done (`stage: done`, whatever the
 *   channels say) or every recorded target channel is live (also covers legacy published cards).
 * - `scheduled`: not done, at least one target channel is still to come, and every one of those
 *   has a booked publish time — whatever the stage (a new clip can be scheduled from review).
 *   It is waiting on the channel, not on a person. A passed time is reported, never promoted.
 * - `channel_pending`: published elsewhere, but a target channel is still planned or a draft.
 * - `review`: the project's own stage is review.
 * - `in_progress`: idea, captured, selected or editing.
 */
export interface ProjectStateView {
  id: string;
  kind: NonNullable<Project["kind"]>;
  stage: Stage;
  state: ProjectState;
  /** True for an explicit review or a remaining channel draft that needs attention. */
  needsUserReview: boolean;
  /** Target channels that are not live yet, with their status. */
  pendingChannels: { channel: PublicationChannel; status: Exclude<Publication["status"], "published">; scheduledAt?: string }[];
  /** Scheduled channels whose booked time has passed without a confirmed live post. */
  scheduledPast: PublicationChannel[];
}

type StateInput = Pick<Project, "id" | "stage" | "kind" | "publications">;

export function projectState(project: StateInput, now: Date = new Date()): ProjectStateView {
  const pending = (project.publications ?? []).filter((p) => p.status !== "published");
  const pendingChannels = pending.map((p) => ({
    channel: p.channel,
    status: p.status as Exclude<Publication["status"], "published">,
    ...(p.scheduledAt ? { scheduledAt: p.scheduledAt } : {}),
  }));
  const scheduledPast = pending
    .filter((p) => p.status === "scheduled" && p.scheduledAt && Date.parse(p.scheduledAt) <= now.getTime())
    .map((p) => p.channel);
  const state = resolveProjectState(project);
  return {
    id: project.id,
    kind: project.kind ?? "content",
    stage: project.stage,
    state,
    needsUserReview: state === "review" || (state === "channel_pending" && pending.some((p) => p.status === "draft")),
    pendingChannels,
    scheduledPast,
  };
}
