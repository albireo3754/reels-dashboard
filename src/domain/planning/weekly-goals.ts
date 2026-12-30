import type { z } from "zod";
import type { Project, Stage } from "../content/project";
import { addDays, weekStart, weekStartsOnOf, seoulDate, weekPlan, weeklyTargetsSchema, type Planning, type PlannedPost, type PlanningUpdate } from "./planning";
import { projectState } from "../content/project-state";
import { isShorts, type Publication, type PublicationChannel } from "../content/publications";
import { finishedBlogDefinitionIds } from "../workflow/workflow-definition";

/** The entry that counts for a goal channel: YouTube counts Shorts only. */
const goalEntry = (p: Project, channel: PublicationChannel): Publication | undefined =>
  p.publications?.find(x => x.channel === channel && (channel !== "youtube" || isShorts(x)));

/**
 * The weekly rhythm: how many posts each channel should get per week, what is still missing this
 * week, and which finished posts (blog and video) to book next. Reads the Dashboard and the planning snapshot only;
 * it never books or posts anything on a channel.
 */
export const goalChannels = ["blog", "naver-clip", "instagram", "youtube"] as const satisfies readonly PublicationChannel[];
export type GoalChannel = (typeof goalChannels)[number];
export const goalChannelLabels: Record<GoalChannel, string> = { blog: "블로그", "naver-clip": "클립", instagram: "릴스", youtube: "쇼츠" };

export const defaultWeeklyTargets: Record<GoalChannel, number> = { blog: 2, "naver-clip": 3, instagram: 2, youtube: 1 };
export type WeeklyTargets = z.infer<typeof weeklyTargetsSchema>;

/**
 * The target fields an update writes. The older single target is the Naver Clip one, so changing either keeps
 * the other in step; channels not given keep their current target.
 */
export function targetFields(current: Planning, update: Pick<PlanningUpdate, "weeklyTarget" | "weeklyTargets">): Partial<Pick<Planning, "weeklyTarget" | "weeklyTargets">> {
  if (!update.weeklyTargets && update.weeklyTarget === undefined) return {};
  const weeklyTargets = { ...weeklyTargetsOf(current), ...update.weeklyTargets, ...(update.weeklyTarget !== undefined ? { "naver-clip": update.weeklyTarget } : {}) };
  const clip = weeklyTargets["naver-clip"];
  return { weeklyTargets, ...(clip >= 1 ? { weeklyTarget: clip } : {}) };
}

/** Booked posts (blog and video) are kept at most this far ahead; the queue never proposes a slot past it. */
export const bookingHorizonDays = 14;

/** Saved targets, or the defaults with the older single Naver Clip target when nothing per channel was saved. */
export function weeklyTargetsOf(planning: Pick<Planning, "weeklyTarget" | "weeklyTargets">): WeeklyTargets {
  return planning.weeklyTargets ?? { ...defaultWeeklyTargets, "naver-clip": planning.weeklyTarget };
}

const readiness: Record<Stage, number> = { published: 0, review: 1, editing: 2, selected: 3, captured: 4, idea: 5, done: 6 };

/**
 * Where a candidate is on the way to a post, so the queue never mixes reviewed work with work still to review:
 * - `draft`: already saved as a draft on the channel; only booking or publishing is left.
 * - `final`: reviewed and finished (a final file, or the project is live elsewhere or done), not on the channel yet.
 * - `review`: the project is waiting for review ("검토 대기"), even when a final file exists.
 * - `production`: still being made.
 * - `reuse`: a live Reel to re-upload as a Naver Clip. The live Reel has passed review already, so this holds even
 *   when the project is back in review for another channel.
 */
export const goalPhases = ["draft", "final", "review", "production", "reuse"] as const;
export type GoalPhase = (typeof goalPhases)[number];
export const goalPhaseLabels: Record<GoalPhase, string> = { draft: "임시저장", final: "완성본", review: "검토 대기", production: "제작 중", reuse: "재업 후보" };

/**
 * A video is ready to book once its review is over: a final file exists, or the project is live elsewhere or done.
 * A project still waiting for review is not ready, even with a final file.
 */
export const isReadyToBook = (project: Project) =>
  projectState(project).state !== "review" && (project.stage === "published" || project.stage === "done" || Boolean(project.resources?.some(r => r.role === "final")));
/**
 * What the queue knows besides the projects. `finishedBlogs`: projects whose blog workflow run (definition id
 * `blog` or `blog-v3`, see finishedBlogDefinitionIds) is `ready` (visual_review passed). The post is reviewed and only the upload is left, and the Dashboard's blog
 * publish can book it straight from the manuscript, so it is proposed like a finished video.
 */
export interface QueueSignals { finishedBlogs?: ReadonlySet<string> }

/**
 * Project ids of blog runs that finished (`ready`), from the workflow `list` result. A run counts by the id of
 * the definition stored in it, so a run of a shared definition file counts like a built-in one.
 */
export function finishedBlogRuns(list: unknown): Set<string> {
  const runs = (list as { runs?: unknown } | null)?.runs;
  if (!Array.isArray(runs)) return new Set();
  return new Set(runs.flatMap(run => {
    const r = run as { definition?: { definition?: { id?: unknown } }; projectId?: unknown; status?: unknown; target?: unknown };
    if (r?.target !== undefined && r.target !== "rosy-blog") return [];
    const id = r?.definition?.definition?.id;
    return typeof id === "string" && finishedBlogDefinitionIds.includes(id) && r.status === "ready" && typeof r.projectId === "string" && r.projectId ? [r.projectId] : [];
  }));
}

/**
 * Review comes first: a channel draft uploaded before the review is over is still waiting for review.
 * A final video file or a post live on another channel says nothing about the blog post, so a planned blog post
 * stays `production` until its blog run has finished (`final`) or it is saved as a draft on the blog.
 */
const phaseOf = (project: Project, status: "planned" | "draft", channel: PublicationChannel, signals: QueueSignals): GoalPhase =>
  projectState(project).state === "review" ? "review"
    : status === "draft" ? "draft"
      : (channel === "blog" ? signals.finishedBlogs?.has(project.id) : isReadyToBook(project)) ? "final"
        : "production";
const byWorkOrder = (a: Project, b: Project) =>
  (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER)
  || readiness[a.stage] - readiness[b.stage]
  || a.title.localeCompare(b.title, "ko");

/**
 * `reuse`: a Reel already live on Instagram with no Naver Clip entry yet. The weekly clip routine re-uploads
 * existing videos, so these fill clip slots after the projects planned for the clip itself.
 */
/** `ready`: the review is over and only booking or uploading is left (`phase` is `draft`, `final` or `reuse`). */
export interface GoalCandidate { projectId: string; title: string; stage: Stage; status: "planned" | "draft" | "reuse"; phase: GoalPhase; ready: boolean; nextAction: string; priority?: number }
export interface ChannelWeek {
  channel: GoalChannel; label: string; target: number;
  published: number; scheduled: number; remaining: number;
  posts: PlannedPost[];
  /** Projects that target this channel but are not booked or live yet, in the user's work order. */
  candidates: GoalCandidate[];
}
export interface WeekGoals { from: string; to: string; calendarCovered: boolean; channels: ChannelWeek[]; totals: { target: number; done: number; remaining: number } }

const candidate = (p: Project, status: GoalCandidate["status"], phase: GoalPhase): GoalCandidate => ({
  projectId: p.id, title: p.title, stage: p.stage, status, phase, ready: phase === "draft" || phase === "final" || phase === "reuse", nextAction: p.nextAction,
  ...(p.priority !== undefined ? { priority: p.priority } : {}),
});
const reelDay = (p: Project) => p.publications?.find(x => x.channel === "instagram" && x.status === "published")?.publishedAt ?? "";

/**
 * Projects still to post on a channel: not complete, and the channel entry is planned or a draft, in the work
 * order. For Naver Clip the live Reels without a clip entry follow, newest first.
 */
function pendingFor(projects: Project[], channel: PublicationChannel, now: Date, signals: QueueSignals): GoalCandidate[] {
  const planned = projects
    .filter(p => projectState(p, now).state !== "complete")
    .flatMap(p => {
      const entry = goalEntry(p, channel);
      return entry && (entry.status === "planned" || entry.status === "draft") ? [{ p, status: entry.status }] : [];
    })
    .sort((a, b) => byWorkOrder(a.p, b.p))
    .map(({ p, status }) => candidate(p, status, phaseOf(p, status, channel, signals)));
  if (channel !== "naver-clip") return planned;
  const reuse = projects
    .filter(p => p.stage !== "done" && reelDay(p) && !p.publications?.some(x => x.channel === "naver-clip"))
    .sort((a, b) => (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER) || reelDay(b).localeCompare(reelDay(a)))
    .map(p => candidate(p, "reuse", "reuse"));
  return [...planned, ...reuse];
}

export function weekGoals(planning: Planning, projects: Project[], from: string, now: Date = new Date(), signals: QueueSignals = {}): WeekGoals {
  const targets = weeklyTargetsOf(planning);
  const channels = goalChannels.map(channel => {
    const target = targets[channel];
    const week = weekPlan(planning, projects, from, channel, target);
    return {
      channel, label: goalChannelLabels[channel], target,
      published: week.published, scheduled: week.scheduled, remaining: Math.max(0, target - week.posts.length),
      posts: week.posts, candidates: pendingFor(projects, channel, now, signals),
    };
  });
  const target = channels.reduce((sum, c) => sum + c.target, 0);
  const done = channels.reduce((sum, c) => sum + Math.min(c.target, c.posts.length), 0);
  const first = weekPlan(planning, projects, from, "naver-clip");
  return { from, to: addDays(from, 7), calendarCovered: first.covered, channels, totals: { target, done, remaining: target - done } };
}

export interface Booking { projectId: string; title: string; at: string; day: string; source: "dashboard" | "calendar" }
export interface Slot { day: string; projectId: string; title: string; phase: GoalPhase }
/**
 * One channel of the posting queue ("게시 대기열"): every goal channel, the blog included. The blog is booked as
 * a scheduled post ("발행 예약"), videos as a scheduled publish ("공개 예약"); the rules are the same.
 */
export interface ChannelQueue {
  channel: GoalChannel; label: string; target: number;
  /** Two weeks of posts: `target * 2`. */
  cap: number;
  booked: Booking[];
  /** Bookings later than the horizon; they still count as booked, but the queue never adds more there. */
  beyond: Booking[];
  open: number;
  full: boolean;
  /** Reviewed posts waiting for a booking (channel drafts, finished cuts, re-uploads), in the user's work order. */
  ready: GoalCandidate[];
  /** Planned for this channel and waiting for review; booked only after the review. */
  inReview: GoalCandidate[];
  /** Planned for this channel but not finished yet. */
  inProduction: number;
  /** The same posts by name, in the user's work order, so an unfinished post is never just a number. */
  production: GoalCandidate[];
  /** The next days to book, one ready post each, never past the horizon or the cap. */
  slots: Slot[];
}
export interface BookingQueue { now: string; until: string; horizonDays: number; channels: ChannelQueue[] }

const dayOf = (at: string) => seoulDate(at);

export function bookingQueue(planning: Planning, projects: Project[], now: Date = new Date(), signals: QueueSignals = {}): BookingQueue {
  const targets = weeklyTargetsOf(planning);
  const today = seoulDate(now);
  const until = addDays(today, bookingHorizonDays);
  const channels = goalChannels.map(channel => {
    const target = targets[channel];
    const cap = target * 2;
    const all = new Map<string, Booking>();
    for (const event of planning.calendar?.events ?? []) {
      if (event.cancelled || event.channel !== channel || Date.parse(event.start) <= now.getTime()) continue;
      const project = projects.find(p => p.id === event.projectId);
      if (project && goalEntry(project, channel)?.status === "published") continue;
      all.set(event.projectId, { projectId: event.projectId, title: project?.title ?? event.title, at: event.start, day: dayOf(event.start), source: "calendar" });
    }
    // A booking recorded on the project is the latest word on that project's time.
    for (const project of projects) {
      const entry = goalEntry(project, channel);
      if (entry?.status !== "scheduled" || !entry.scheduledAt || Date.parse(entry.scheduledAt) <= now.getTime()) continue;
      all.set(project.id, { projectId: project.id, title: project.title, at: entry.scheduledAt, day: dayOf(entry.scheduledAt), source: "dashboard" });
    }
    const sorted = [...all.values()].sort((a, b) => a.at.localeCompare(b.at));
    const booked = sorted.filter(b => b.day < until);
    const beyond = sorted.filter(b => b.day >= until);
    const open = Math.max(0, cap - booked.length - beyond.length);
    const pending = pendingFor(projects, channel, now, signals).filter(c => !all.has(c.projectId));
    const ready = pending.filter(c => c.ready);
    const inReview = pending.filter(c => c.phase === "review");
    const production = pending.filter(c => c.phase === "production");
    const slots = target > 0 ? spread(sorted.map(b => b.day), ready, Math.min(open, ready.length), today, until, Math.max(1, Math.floor(7 / target))) : [];
    return {
      channel, label: goalChannelLabels[channel], target, cap, booked, beyond, open, full: open === 0,
      ready, inReview, inProduction: production.length, production, slots,
    };
  });
  return { now: now.toISOString(), until, horizonDays: bookingHorizonDays, channels };
}

const gap = (a: string, b: string) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / 86_400_000;
/**
 * Picks free days from tomorrow up to (not including) `until`, first keeping `step` days from every booking
 * (an even weekly rhythm), then any free day if that left items unplaced. Earlier days fill first.
 */
function spread(taken: string[], items: GoalCandidate[], wanted: number, today: string, until: string, step: number): Slot[] {
  const days: string[] = [];
  for (let day = addDays(today, 1); day < until; day = addDays(day, 1)) days.push(day);
  const used = [...taken];
  const picked: string[] = [];
  for (const minimum of [step, 1]) {
    for (const day of days) {
      if (picked.length >= wanted) break;
      if (used.every(t => gap(t, day) >= minimum)) { picked.push(day); used.push(day); }
    }
  }
  return picked.sort().map((day, index) => ({ day, projectId: items[index].projectId, title: items[index].title, phase: items[index].phase }));
}

export interface WeeklyGoalsView { thisWeek: WeekGoals; nextWeek: WeekGoals; queue: BookingQueue; targets: WeeklyTargets }
export function weeklyGoalsView(planning: Planning, projects: Project[], now: Date = new Date(), signals: QueueSignals = {}): WeeklyGoalsView {
  const from = weekStart(now, weekStartsOnOf(planning));
  return {
    thisWeek: weekGoals(planning, projects, from, now, signals),
    nextWeek: weekGoals(planning, projects, addDays(from, 7), now, signals),
    queue: bookingQueue(planning, projects, now, signals),
    targets: weeklyTargetsOf(planning),
  };
}
