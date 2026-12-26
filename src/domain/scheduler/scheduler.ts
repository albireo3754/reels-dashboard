import { z } from "zod";
import { Cron } from "croner";

/**
 * Built-in schedules kept in `<userData>/scheduler/schedules.json`.
 * One trigger kind (cron) and two action kinds (aside, photos-sync); both are
 * discriminated unions so another kind can be added without a file migration.
 */
export const scheduleIdSchema = z.string().regex(/^[a-z0-9-]{3,40}$/, "id: 3-40 of a-z, 0-9 and -");
/** A skill folder name: no slashes, dots or path pieces. */
export const skillNameSchema = z.string().regex(/^[a-z0-9-]{3,40}$/, "skill: 3-40 of a-z, 0-9 and -");

export const DEFAULT_TIMEZONE = "Asia/Seoul";
export const DEFAULT_CRON = "10 18 * * *";
/** Default time of a photos-sync schedule. */
export const PHOTOS_SYNC_CRON = "20 4 * * *";
export const DEFAULT_CATCH_UP_MINUTES = 300;
export const DEFAULT_TIMEOUT_MINUTES = 45;
/** A daily schedule with this window always runs its latest missed time, whenever the app opens. */
export const MAX_CATCH_UP_MINUTES = 1440;

function validTimezone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
/** Five space-separated fields that croner accepts (no seconds field). */
function validCron(value: string) {
  if (value.trim().split(/\s+/).length !== 5) return false;
  try {
    new Cron(value, { paused: true });
    return true;
  } catch {
    return false;
  }
}

export const cronTriggerSchema = z.strictObject({
  type: z.literal("cron"),
  expr: z.string().max(100).refine(validCron, "expr: five-field cron expression, e.g. '10 18 * * *'"),
  timezone: z.string().max(64).refine(validTimezone, "timezone: IANA name, e.g. Asia/Seoul").default(DEFAULT_TIMEZONE),
});
export const triggerSchema = z.discriminatedUnion("type", [cronTriggerSchema]);
export type ScheduleTrigger = z.infer<typeof triggerSchema>;

export const misfireSchema = z.strictObject({
  catchUpWithinMinutes: z.number().int().min(0).max(MAX_CATCH_UP_MINUTES).default(DEFAULT_CATCH_UP_MINUTES)
    .describe("Run the latest missed time if the app is up within this many minutes after it; older times are recorded as missed."),
});
export const limitsSchema = z.strictObject({
  timeoutMinutes: z.number().int().min(1).max(120).default(DEFAULT_TIMEOUT_MINUTES),
  /** Ignored since 2026-12-12: how often a schedule runs is its cron expression. Kept so existing schedules.json files still parse. */
  maxRunsPerDay: z.number().int().min(1).max(24).optional()
    .describe("Ignored: the cron expression decides how often the schedule runs. Accepted only so older definitions keep parsing."),
});

const paramKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/);
const paramValue = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
export const paramsSchema = z
  .record(paramKey, paramValue)
  .refine((value) => Object.keys(value).length <= 20, "params: at most 20 keys");
const hostProfileSchema = z.string().min(1).max(100).regex(/^[\p{L}\p{N}._-]+$/u, "hostProfile: an id or name from 'aside host profiles'");
const modelSchema = z.string().min(1).max(100).regex(/^[A-Za-z0-9._:/-]+$/, "model: provider/model id");

/** The aside executable is never configured here: it is resolved at runtime (REELS_ASIDE_BIN for tests only). */
export const asideActionSchema = z.strictObject({
  kind: z.literal("aside"),
  skill: skillNameSchema,
  hostProfile: hostProfileSchema.optional(),
  model: modelSchema.optional(),
  params: paramsSchema.default({}),
});
const captureDate = z.iso.date();
/** Copies recent Photos into app storage and writes a report (docs/photos-sync.md). */
export const photosSyncActionSchema = z.strictObject({
  kind: z.literal("photos-sync"),
  /** First capture date of the very first run; later runs continue from where they got to. */
  since: captureDate.optional(),
});
export const actionSchema = z.discriminatedUnion("kind", [asideActionSchema, photosSyncActionSchema]);
export type ScheduleAction = z.infer<typeof actionSchema>;
export type AsideAction = z.infer<typeof asideActionSchema>;
/** Runs that share a key never overlap. Photos copies and Aside sessions do not block each other. */
export const actionLockKey = (action: Pick<ScheduleAction, "kind">) => (action.kind === "photos-sync" ? "photos" : "aside");

const iso = z.string().datetime();
export const scheduleSchema = z.strictObject({
  id: scheduleIdSchema,
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  pausedReason: z.string().max(200).optional(),
  trigger: triggerSchema,
  misfire: misfireSchema.default({ catchUpWithinMinutes: DEFAULT_CATCH_UP_MINUTES }),
  limits: limitsSchema.default({ timeoutMinutes: DEFAULT_TIMEOUT_MINUTES }),
  action: actionSchema,
  createdAt: iso,
  updatedAt: iso,
});
export type Schedule = z.infer<typeof scheduleSchema>;

export const scheduleFileSchema = z.strictObject({
  version: z.literal(1),
  schedules: z.array(scheduleSchema).max(20),
});
export type ScheduleFile = z.infer<typeof scheduleFileSchema>;

export const runStatusSchema = z.enum([
  "pending",
  "running",
  "ok",
  "partial",
  "failed",
  "blocked",
  "missed",
  "skipped",
  "interrupted",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;
export const runTriggerSchema = z.enum(["cron", "catchup", "manual"]);
export type RunTrigger = z.infer<typeof runTriggerSchema>;
/** Statuses that count as a started run for startedToday (get_schedules). */
export const startedStatuses = ["running", "ok", "partial", "failed", "interrupted"] as const satisfies readonly RunStatus[];

// ---- Tool inputs (MCP and `reels` CLI). Every object is strict, so an executable path or unknown key is rejected.

export const getSchedulesInput = z.strictObject({ id: scheduleIdSchema.optional() });
export const setScheduleInput = z.strictObject({
  id: scheduleIdSchema.describe("Stable id; a new id creates the schedule."),
  name: z.string().trim().min(1).max(80).optional().describe("Name the app shows."),
  enabled: z.boolean().optional().describe("false pauses, true resumes (and clears pausedReason)."),
  trigger: z
    .strictObject({
      type: z.literal("cron").default("cron"),
      expr: cronTriggerSchema.shape.expr,
      timezone: cronTriggerSchema.shape.timezone,
    })
    .optional()
    .describe(`Default for a new schedule: {"expr":"${DEFAULT_CRON}","timezone":"${DEFAULT_TIMEZONE}"}. A changed trigger restarts its catch-up cursor at now.`),
  misfire: z.strictObject({ catchUpWithinMinutes: misfireSchema.shape.catchUpWithinMinutes.removeDefault() })
    .optional()
    .describe("How many minutes after a missed time the run may still start."),
  limits: z
    .strictObject({
      timeoutMinutes: limitsSchema.shape.timeoutMinutes.removeDefault().optional(),
      maxRunsPerDay: limitsSchema.shape.maxRunsPerDay,
    })
    .optional()
    .describe("timeoutMinutes ends a run that takes longer; maxRunsPerDay is ignored."),
  action: z
    .strictObject({
      kind: z.enum(["aside", "photos-sync"]).optional().describe("Only for a new schedule; default aside. An id keeps its kind."),
      since: captureDate.optional().describe("photos-sync only: first capture date of the first run."),
      skill: skillNameSchema.optional().describe("Aside user skill folder name; required for a new aside schedule."),
      hostProfile: hostProfileSchema.nullable().optional().describe("null clears it."),
      model: modelSchema.nullable().optional().describe("null clears it."),
      params: paramsSchema.optional().describe("Replaces all params: string (≤200 chars), number or boolean values, ≤20 keys."),
    })
    .optional()
    .describe("What a run does. A new aside schedule needs skill."),
});
export type SetScheduleInput = z.infer<typeof setScheduleInput>;
export const runScheduleNowInput = z.strictObject({ id: scheduleIdSchema });
export const getScheduleRunsInput = z.strictObject({
  id: scheduleIdSchema.optional(),
  status: runStatusSchema.optional().describe("Only runs with this status."),
  limit: z.number().int().min(1).max(50).default(20).describe("At most this many runs."),
});
export type GetScheduleRunsInput = z.infer<typeof getScheduleRunsInput>;

/** Apply a set-schedule input to the current definition (or the defaults for a new id). */
export function mergeSchedule(current: Schedule | undefined, input: SetScheduleInput, now: Date): Schedule {
  const stamp = now.toISOString();
  const kind = current?.action.kind ?? input.action?.kind ?? "aside";
  if (input.action?.kind && input.action.kind !== kind)
    throw new Error("SCHEDULE_KIND_FIXED: an existing schedule keeps its action kind; use a new id.");
  const foreign = kind === "aside" ? (["since"] as const) : (["skill", "hostProfile", "model", "params"] as const);
  for (const key of foreign)
    if (input.action?.[key] !== undefined) throw new Error(`SCHEDULE_ACTION_FIELD: ${key} does not belong to a ${kind} action.`);
  if (!current && kind === "aside" && !input.action?.skill) throw new Error("SCHEDULE_INCOMPLETE: a new schedule needs action.skill.");
  const photos = kind === "photos-sync";
  const base: Schedule = current ?? {
    id: input.id,
    name: input.id,
    enabled: true,
    trigger: { type: "cron", expr: photos ? PHOTOS_SYNC_CRON : DEFAULT_CRON, timezone: DEFAULT_TIMEZONE },
    misfire: { catchUpWithinMinutes: photos ? MAX_CATCH_UP_MINUTES : DEFAULT_CATCH_UP_MINUTES },
    limits: { timeoutMinutes: photos ? 120 : DEFAULT_TIMEOUT_MINUTES },
    action: photos ? { kind: "photos-sync" } : { kind: "aside", skill: input.action!.skill!, params: {} },
    createdAt: stamp,
    updatedAt: stamp,
  };
  const action = { ...base.action };
  if (action.kind === "photos-sync") {
    if (input.action?.since) action.since = input.action.since;
  } else {
    if (input.action?.skill) action.skill = input.action.skill;
    if (input.action?.params) action.params = input.action.params;
    for (const key of ["hostProfile", "model"] as const) {
      const value = input.action?.[key];
      if (value === null) delete action[key];
      else if (value !== undefined) action[key] = value;
    }
  }
  const enabled = input.enabled ?? base.enabled;
  const next = {
    ...base,
    ...(input.name ? { name: input.name } : {}),
    enabled,
    trigger: input.trigger ? { type: "cron" as const, expr: input.trigger.expr, timezone: input.trigger.timezone } : base.trigger,
    misfire: input.misfire ? { ...base.misfire, ...input.misfire } : base.misfire,
    limits: { ...base.limits, ...input.limits },
    action,
    updatedAt: stamp,
  };
  // Re-enabling is the user's acknowledgement of whatever paused the schedule.
  if (input.enabled === true) delete (next as Partial<Schedule>).pausedReason;
  return scheduleSchema.parse(next);
}

// ---- Result an aside run must end with (the last ```json block of its output).

export const blockedCodes = ["login", "captcha", "restricted", "account-mismatch", "app-offline", "errors", "other"] as const;
/** Account-level stops: the schedule pauses itself until the user turns it on again. */
export const pausingBlockedCodes = ["login", "captcha", "restricted", "account-mismatch"] as const;
const count = z.number().int().min(0);
/** Only the keys the verdict needs are checked; unknown keys are ignored (LLM output may add some). */
export const asideResultSchema = z.object({
  runId: z.string().min(1).max(100),
  accountVerified: z.boolean(),
  accepted: count,
  visited: count,
  commented: count,
  liked: count,
  records: z.array(
    z.object({
      postUrl: z.string().min(1).max(2048),
      action: z.string().max(20).optional(),
      status: z.string().max(20).optional(),
    }),
  ).max(100),
  blocked: z.union([
    z.null(),
    z.object({ code: z.enum(blockedCodes), detail: z.string().max(200).optional() }),
  ]),
  acceptedOnly: z.array(z.string().max(64)).max(100).optional(),
  skipped: z.array(z.unknown()).max(100).optional(),
  notes: z.string().max(2000).optional(),
});
export type AsideResult = z.infer<typeof asideResultSchema>;
