import { z } from "zod";

/**
 * 여러 날짜의 Photos 촬영 목록과 선별 상태를 앱 프로필에 남기는 카탈로그.
 *
 * 네이티브 색인은 한 번에 한 날짜만 메모리에 두고 재시작하면 사라진다. 그래서
 * 날짜별 촬영 목록(그룹·자산), 검토(포함·제외·미정), 편집 프로젝트 연결을 이
 * 파일에 남기고, 다음에 그 날짜를 다시 색인했을 때 현재 Photos 조회 결과와
 * 대조한다. 자산은 PhotoKit의 안정적인 local identifier로 식별하며
 * indexRunID는 "이 목록이 어느 색인 실행에서 나왔는지"만 나타낸다.
 *
 * 사진 원본은 복제하지 않는다: 촬영 날짜, 그룹 구성, 자산 ID와 메타데이터,
 * 검토 상태, 연결된 편집 프로젝트 ID만 남긴다.
 */
export const photoReviewStates = ["undecided", "included", "excluded"] as const;
export type PhotoReviewState = (typeof photoReviewStates)[number];

/** 저장된 목록에 남아 있지만 현재 색인 결과에는 없는 자산. */
export type PhotoAssetAvailability = "present" | "missing";

export interface PhotosCatalogAsset {
  /** PhotoKit local identifier: 재색인해도 같은 자산을 가리키는 식별자. */
  assetId: string;
  /** 마지막으로 확인된 촬영 그룹. */
  groupId: string;
  /** groups.show로 상세를 확인하기 전에는 비어 있다. */
  mediaKind?: "photo" | "video";
  publicFilename?: string;
  capturedAt?: string;
  durationSeconds?: number;
  review: PhotoReviewState;
  reviewUpdatedAt?: string;
  /** 이 자산으로 만든 편집 프로젝트(있으면). */
  editId?: string;
  firstSeenAt: string;
  /** 이 자산을 마지막으로 본 색인 실행. */
  lastSeenRunId: string;
  availability: PhotoAssetAvailability;
  /** availability가 missing이 된 시각. */
  missingSince?: string;
}

export interface PhotosCatalogGroup {
  groupId: string;
  level: "coarse" | "fine";
  start?: string;
  end?: string;
  warnings: string[];
  assetIds: string[];
}

export type PhotosMissingReason = "deleted" | "permission-limited" | "unknown";

export interface PhotosDayVerification {
  /** 대조에 쓴 현재 색인 실행. */
  indexRunId: string;
  checkedAt: string;
  permission: string;
  indexRunChanged: boolean;
  permissionChanged: boolean;
  stored: number;
  current: number;
  added: number;
  missing: number;
  addedAssetIds: string[];
  missingAssetIds: string[];
  /** 사라진 자산의 추정 이유. limited 권한에서는 삭제로 단정하지 않는다. */
  missingReason: PhotosMissingReason;
  /** 포함·제외를 정해 두었는데 현재 목록에 없는 자산. */
  reviewedMissingAssetIds: string[];
}

export interface PhotosCatalogDay {
  localDate: string;
  /** 그룹·자산 목록을 실제로 기록한 색인 실행. */
  indexRunId: string;
  indexedAt: string;
  /** 기록 당시 Photos 권한 상태. */
  permission: string;
  level: "coarse" | "fine";
  groups: PhotosCatalogGroup[];
  assets: Record<string, PhotosCatalogAsset>;
  /** 마지막으로 현재 Photos와 대조한 결과(재색인 때 갱신). */
  verification?: PhotosDayVerification;
}

export interface PhotosCatalogPendingIndex {
  indexRunId: string;
  permission: string;
  at: string;
}

export interface PhotosCatalog {
  schemaVersion: 1;
  updatedAt: string;
  days: Record<string, PhotosCatalogDay>;
  /** sync만 하고 그룹 목록을 아직 받지 않은 색인 실행. */
  pending: Record<string, PhotosCatalogPendingIndex>;
}

/** 오래된 날짜는 버린다(최근 60일). 하루 자산·그룹 수에도 상한을 둔다. */
export const maxCatalogDays = 60;
export const maxCatalogAssetsPerDay = 5000;
export const maxCatalogGroupsPerDay = 200;

const epoch = "1970-01-01T00:00:00.000Z";
export const emptyPhotosCatalog = (): PhotosCatalog => ({
  schemaVersion: 1,
  updatedAt: epoch,
  days: {},
  pending: {},
});

const reviewSchema = z.enum(photoReviewStates);
const assetSchema = z.object({
  assetId: z.string().min(1),
  groupId: z.string(),
  mediaKind: z.enum(["photo", "video"]).optional(),
  publicFilename: z.string().optional(),
  capturedAt: z.string().optional(),
  durationSeconds: z.number().optional(),
  review: reviewSchema,
  reviewUpdatedAt: z.string().optional(),
  editId: z.string().optional(),
  firstSeenAt: z.string(),
  lastSeenRunId: z.string(),
  availability: z.enum(["present", "missing"]),
  missingSince: z.string().optional(),
});
const groupSchema = z.object({
  groupId: z.string().min(1),
  level: z.enum(["coarse", "fine"]),
  start: z.string().optional(),
  end: z.string().optional(),
  warnings: z.array(z.string()),
  assetIds: z.array(z.string()),
});
const verificationSchema = z.object({
  indexRunId: z.string(),
  checkedAt: z.string(),
  permission: z.string(),
  indexRunChanged: z.boolean(),
  permissionChanged: z.boolean(),
  stored: z.number(),
  current: z.number(),
  added: z.number(),
  missing: z.number(),
  addedAssetIds: z.array(z.string()),
  missingAssetIds: z.array(z.string()),
  missingReason: z.enum(["deleted", "permission-limited", "unknown"]),
  reviewedMissingAssetIds: z.array(z.string()),
});
const daySchema = z.object({
  localDate: z.string(),
  indexRunId: z.string(),
  indexedAt: z.string(),
  permission: z.string(),
  level: z.enum(["coarse", "fine"]),
  groups: z.array(groupSchema),
  assets: z.record(z.string(), assetSchema),
  verification: verificationSchema.optional(),
});
export const photosCatalogSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string(),
  days: z.record(z.string(), daySchema),
  pending: z.record(
    z.string(),
    z.object({
      indexRunId: z.string(),
      permission: z.string(),
      at: z.string(),
    }),
  ),
}) satisfies z.ZodType<PhotosCatalog>;

/** 저장 파일을 읽은 값이 카탈로그 형식인지 확인한다. */
export function parsePhotosCatalog(value: unknown): PhotosCatalog {
  const parsed = photosCatalogSchema.safeParse(value);
  if (!parsed.success)
    throw new Error("Photos 촬영 목록 저장 파일을 읽지 못했어요.");
  return parsed.data as PhotosCatalog;
}

const newCatalog = (catalog: PhotosCatalog, now: Date): PhotosCatalog => ({
  ...catalog,
  updatedAt: now.toISOString(),
});

/**
 * 색인이 시작됐다는 표시만 남긴다. 자산 목록은 groups.list 결과로 기록한다.
 * 이전 날짜 기록은 그대로 두어, 다음 기록에서 이전 목록과 대조할 수 있게 한다.
 */
export function beginPhotosDayIndex(
  catalog: PhotosCatalog,
  input: {
    localDate: string;
    indexRunId: string;
    permission: string;
    now: Date;
  },
): PhotosCatalog {
  const pending = {
    ...catalog.pending,
    [input.localDate]: {
      indexRunId: input.indexRunId,
      permission: input.permission,
      at: input.now.toISOString(),
    },
  };
  return newCatalog({ ...catalog, pending: prunePending(pending) }, input.now);
}

export interface RecordPhotosDayInput {
  localDate: string;
  indexRunId: string;
  /** 색인 당시 권한. 없으면 pending 값이나 이전 기록을 쓴다. */
  permission?: string;
  level: "coarse" | "fine";
  groups: Array<{
    id: string;
    level: "coarse" | "fine";
    start?: string;
    end?: string;
    assetIDs: string[];
    warnings: string[];
  }>;
  /** groups.show/inspect로 확인한 자산 상세(선택). */
  assets?: Array<{
    id: string;
    mediaKind: "photo" | "video";
    publicFilename?: string;
    capturedAt?: string;
    durationSeconds?: number;
  }>;
  now: Date;
}

export interface RecordPhotosDayResult {
  catalog: PhotosCatalog;
  day: PhotosCatalogDay;
  verification?: PhotosDayVerification;
}

const permissionFor = (
  catalog: PhotosCatalog,
  input: RecordPhotosDayInput,
  previous: PhotosCatalogDay | undefined,
) =>
  input.permission ??
  catalog.pending[input.localDate]?.permission ??
  previous?.permission ??
  "unknown";

const missingReasonFor = (permission: string): PhotosMissingReason =>
  ["limited", "denied", "restricted"].includes(permission)
    ? "permission-limited"
    : permission === "authorized"
      ? "deleted"
      : "unknown";

/**
 * 한 날짜의 현재 색인 결과를 저장한다. 이전 저장 목록과 자산 집합이 다르면
 * 추가·누락·권한 변경을 verification으로 남긴다. 같은 색인 실행 안에서 다시
 * 기록하면(그룹 크기 전환 등) 대조 결과는 유지한다.
 */
export function recordPhotosDay(
  catalog: PhotosCatalog,
  input: RecordPhotosDayInput,
): RecordPhotosDayResult {
  if (input.groups.length > maxCatalogGroupsPerDay)
    throw new Error(
      `PHOTOS_CATALOG_LIMIT: 그룹이 너무 많아요(${input.groups.length}개, 최대 ${maxCatalogGroupsPerDay}개). 그룹 크기를 방문 단위로 바꿔보세요.`,
    );
  const previous = catalog.days[input.localDate];
  const permission = permissionFor(catalog, input, previous);
  const at = input.now.toISOString();
  const details = new Map((input.assets ?? []).map((a) => [a.id, a]));

  const groups: PhotosCatalogGroup[] = input.groups.map((g) => ({
    groupId: g.id,
    level: g.level,
    ...(g.start ? { start: g.start } : {}),
    ...(g.end ? { end: g.end } : {}),
    warnings: g.warnings,
    assetIds: g.assetIDs,
  }));
  const currentIds: string[] = [];
  const seen = new Set<string>();
  for (const group of groups)
    for (const id of group.assetIds)
      if (!seen.has(id)) {
        seen.add(id);
        currentIds.push(id);
      }
  if (currentIds.length > maxCatalogAssetsPerDay)
    throw new Error(
      `PHOTOS_CATALOG_LIMIT: 한 날짜의 촬영본이 너무 많아요(${currentIds.length}개, 최대 ${maxCatalogAssetsPerDay}개).`,
    );

  const groupOf = new Map<string, string>();
  for (const group of groups)
    for (const id of group.assetIds) groupOf.set(id, group.groupId);

  const assets: Record<string, PhotosCatalogAsset> = {};
  for (const id of currentIds) {
    const before = previous?.assets[id];
    const detail = details.get(id);
    const { missingSince: _restored, ...kept } = before ?? {
      assetId: id,
      groupId: groupOf.get(id) ?? "",
      review: "undecided" as PhotoReviewState,
      firstSeenAt: at,
      lastSeenRunId: input.indexRunId,
      availability: "present" as PhotoAssetAvailability,
    };
    assets[id] = {
      ...kept,
      groupId: groupOf.get(id) ?? before?.groupId ?? "",
      ...(detail?.mediaKind ? { mediaKind: detail.mediaKind } : {}),
      ...(detail?.publicFilename ? { publicFilename: detail.publicFilename } : {}),
      ...(detail?.capturedAt ? { capturedAt: detail.capturedAt } : {}),
      ...(detail?.durationSeconds !== undefined
        ? { durationSeconds: detail.durationSeconds }
        : {}),
      lastSeenRunId: input.indexRunId,
      availability: "present",
    };
  }

  // 이전에 저장된 자산이 지금 목록에 없으면 지우지 않고 missing으로 남긴다.
  const missingIds: string[] = [];
  for (const [id, before] of Object.entries(previous?.assets ?? {})) {
    if (seen.has(id)) continue;
    missingIds.push(id);
    assets[id] = {
      ...before,
      availability: "missing",
      missingSince: before.missingSince ?? at,
    };
  }

  const sameRun = previous?.indexRunId === input.indexRunId;
  const verification =
    previous && !sameRun
      ? buildVerification({
          previous,
          indexRunId: input.indexRunId,
          permission,
          currentIds,
          now: input.now,
        })
      : previous?.verification;

  const day: PhotosCatalogDay = {
    localDate: input.localDate,
    indexRunId: input.indexRunId,
    indexedAt: at,
    permission,
    level: input.level,
    groups,
    assets,
    ...(verification ? { verification } : {}),
  };
  const pending = { ...catalog.pending };
  delete pending[input.localDate];
  const days = { ...catalog.days, [input.localDate]: day };
  return {
    catalog: newCatalog({ ...catalog, days: pruneDays(days), pending }, input.now),
    day,
    ...(verification ? { verification } : {}),
  };
}

function buildVerification(input: {
  previous: PhotosCatalogDay;
  indexRunId: string;
  permission: string;
  currentIds: string[];
  now: Date;
}): PhotosDayVerification {
  const previousIds = Object.keys(input.previous.assets);
  const current = new Set(input.currentIds);
  const previousSet = new Set(previousIds);
  const addedAssetIds = input.currentIds.filter((id) => !previousSet.has(id));
  const missingAssetIds = previousIds.filter((id) => !current.has(id));
  const reviewedMissingAssetIds = missingAssetIds.filter((id) => {
    const review = input.previous.assets[id]?.review;
    return review === "included" || review === "excluded";
  });
  return {
    indexRunId: input.indexRunId,
    checkedAt: input.now.toISOString(),
    permission: input.permission,
    indexRunChanged: input.previous.indexRunId !== input.indexRunId,
    permissionChanged: input.previous.permission !== input.permission,
    stored: previousIds.length,
    current: input.currentIds.length,
    added: addedAssetIds.length,
    missing: missingAssetIds.length,
    addedAssetIds,
    missingAssetIds,
    missingReason: missingReasonFor(input.permission),
    reviewedMissingAssetIds,
  };
}

/**
 * groups.show나 미리보기에서 확인한 자산 상세를 채운다. 목록에 없는 자산은
 * 새로 만들지 않는다(그룹 목록이 기준이다).
 */
export function enrichPhotosDayAssets(
  catalog: PhotosCatalog,
  input: {
    localDate: string;
    indexRunId: string;
    assets: NonNullable<RecordPhotosDayInput["assets"]>;
    now: Date;
  },
): PhotosCatalog {
  const day = catalog.days[input.localDate];
  if (!day || day.indexRunId !== input.indexRunId) return catalog;
  let changed = false;
  const assets = { ...day.assets };
  for (const detail of input.assets) {
    const before = assets[detail.id];
    if (!before) continue;
    assets[detail.id] = {
      ...before,
      mediaKind: detail.mediaKind,
      ...(detail.publicFilename ? { publicFilename: detail.publicFilename } : {}),
      ...(detail.capturedAt ? { capturedAt: detail.capturedAt } : {}),
      ...(detail.durationSeconds !== undefined
        ? { durationSeconds: detail.durationSeconds }
        : {}),
    };
    changed = true;
  }
  if (!changed) return catalog;
  return newCatalog(
    {
      ...catalog,
      days: { ...catalog.days, [input.localDate]: { ...day, assets } },
    },
    input.now,
  );
}

export interface SetPhotosReviewResult {
  catalog: PhotosCatalog;
  day: PhotosCatalogDay;
  /** 저장 목록에 없어 반영하지 못한 자산. */
  unknownAssetIds: string[];
}

/** 포함·제외·미정 상태를 저장한다. 사진 원본은 건드리지 않는다. */
export function setPhotosReview(
  catalog: PhotosCatalog,
  input: {
    localDate: string;
    assetIds: string[];
    state: PhotoReviewState;
    now: Date;
  },
): SetPhotosReviewResult {
  const day = catalog.days[input.localDate];
  if (!day)
    throw new Error(
      "PHOTOS_DAY_NOT_SAVED: 저장된 촬영 목록이 없는 날짜예요. 먼저 그 날짜를 색인해주세요.",
    );
  const at = input.now.toISOString();
  const assets = { ...day.assets };
  const unknownAssetIds: string[] = [];
  for (const id of new Set(input.assetIds)) {
    const before = assets[id];
    if (!before) {
      unknownAssetIds.push(id);
      continue;
    }
    assets[id] = { ...before, review: input.state, reviewUpdatedAt: at };
  }
  const next: PhotosCatalogDay = { ...day, assets };
  const updated = newCatalog(
    { ...catalog, days: { ...catalog.days, [input.localDate]: next } },
    input.now,
  );
  return { catalog: updated, day: next, unknownAssetIds };
}

/** 자산으로 만든 편집 프로젝트를 저장 목록에 연결한다(한 번에 여러 개). */
export function linkPhotosAssetEdits(
  catalog: PhotosCatalog,
  input: {
    links: Array<{ assetId: string; editId: string }>;
    now: Date;
  },
): { catalog: PhotosCatalog; localDates: string[] } {
  const days = { ...catalog.days };
  const localDates: string[] = [];
  for (const link of input.links) {
    for (const [localDate, day] of Object.entries(days)) {
      const before = day.assets[link.assetId];
      if (!before || before.editId === link.editId) continue;
      days[localDate] = {
        ...day,
        assets: {
          ...day.assets,
          [link.assetId]: { ...before, editId: link.editId },
        },
      };
      localDates.push(localDate);
      break;
    }
  }
  return localDates.length
    ? { catalog: newCatalog({ ...catalog, days }, input.now), localDates }
    : { catalog, localDates };
}

export interface PhotosDayCounts {
  assets: number;
  included: number;
  excluded: number;
  undecided: number;
  missing: number;
  edits: number;
  groups: number;
}

export function photosDayCounts(day: PhotosCatalogDay): PhotosDayCounts {
  const counts: PhotosDayCounts = {
    assets: Object.keys(day.assets).length,
    included: 0,
    excluded: 0,
    undecided: 0,
    missing: 0,
    edits: 0,
    groups: day.groups.length,
  };
  for (const asset of Object.values(day.assets)) {
    counts[asset.review] += 1;
    if (asset.availability === "missing") counts.missing += 1;
    if (asset.editId) counts.edits += 1;
  }
  return counts;
}

export interface PhotosCatalogDaySummary {
  localDate: string;
  indexRunId: string;
  indexedAt: string;
  permission: string;
  level: "coarse" | "fine";
  counts: PhotosDayCounts;
  verification?: PhotosDayVerification;
}

export interface PhotosCatalogOverview {
  schemaVersion: 1;
  updatedAt: string;
  days: PhotosCatalogDaySummary[];
  /** 저장 파일을 읽지 못해 새로 시작했을 때의 안내(원본은 따로 보관). */
  warning?: string;
}

export const photosDaySummary = (day: PhotosCatalogDay): PhotosCatalogDaySummary => ({
  localDate: day.localDate,
  indexRunId: day.indexRunId,
  indexedAt: day.indexedAt,
  permission: day.permission,
  level: day.level,
  counts: photosDayCounts(day),
  ...(day.verification ? { verification: day.verification } : {}),
});

/** 최근 촬영 날짜부터. */
export function photosCatalogOverview(
  catalog: PhotosCatalog,
  warning?: string,
): PhotosCatalogOverview {
  return {
    schemaVersion: 1,
    updatedAt: catalog.updatedAt,
    days: Object.values(catalog.days)
      .map(photosDaySummary)
      .sort((a, b) => b.localDate.localeCompare(a.localDate)),
    ...(warning ? { warning } : {}),
  };
}

export interface PhotosCatalogDayView extends PhotosCatalogDaySummary {
  groups: PhotosCatalogGroup[];
  assets?: PhotosCatalogAsset[];
}

export function photosDayView(
  day: PhotosCatalogDay,
  { includeAssets }: { includeAssets: boolean },
): PhotosCatalogDayView {
  return {
    ...photosDaySummary(day),
    groups: day.groups,
    ...(includeAssets
      ? {
          assets: Object.values(day.assets).sort(
            (a, b) =>
              // 촬영 시각을 모르는 자산은 뒤로 보낸다.
              (a.capturedAt ?? "\uffff").localeCompare(
                b.capturedAt ?? "\uffff",
              ) || a.assetId.localeCompare(b.assetId),
          ),
        }
      : {}),
  };
}

export type PhotosCatalogActionCode = "STALE_INDEX_RUN" | "MISSING_ASSETS";
export type PhotosCatalogActionCheck =
  | { allowed: true; localDate?: string }
  | {
      allowed: false;
      code: PhotosCatalogActionCode;
      localDate: string;
      message: string;
      missingAssetIds?: string[];
    };

/**
 * 저장 목록에서 만든 내보내기·이동 계획을 실행하기 전에 현재 자산과 대조한다.
 * 저장된 목록이 없는 그룹은 기존 네이티브 검증만 따른다(여기서 막지 않는다).
 */
export function photosCatalogActionCheck(
  catalog: PhotosCatalog,
  input: { indexRunId: string; groupId?: string; assetIds: string[] },
): PhotosCatalogActionCheck {
  const day = Object.values(catalog.days).find(
    (candidate) =>
      candidate.indexRunId === input.indexRunId ||
      (input.groupId !== undefined &&
        candidate.groups.some((g) => g.groupId === input.groupId)) ||
      input.assetIds.some((id) => id in candidate.assets),
  );
  if (!day) return { allowed: true };
  if (day.indexRunId !== input.indexRunId)
    return {
      allowed: false,
      code: "STALE_INDEX_RUN",
      localDate: day.localDate,
      message: `PHOTOS_CATALOG_STALE: ${day.localDate} 저장 목록은 다른 색인 실행(${day.indexRunId})의 것이에요. 그 날짜를 다시 색인하고 대조한 뒤 계획을 만들어주세요.`,
    };
  const missingAssetIds = input.assetIds.filter(
    (id) => day.assets[id]?.availability === "missing",
  );
  if (missingAssetIds.length)
    return {
      allowed: false,
      code: "MISSING_ASSETS",
      localDate: day.localDate,
      message: `PHOTOS_ASSET_MISSING: 현재 Photos 목록에 없는 자산이 계획에 들어 있어요 (${missingAssetIds.join(", ")}). 그 날짜를 다시 색인해 대조한 뒤 계획을 만들어주세요.`,
      missingAssetIds,
    };
  return { allowed: true, localDate: day.localDate };
}

function pruneDays(days: Record<string, PhotosCatalogDay>) {
  const keys = Object.keys(days);
  if (keys.length <= maxCatalogDays) return days;
  const kept = keys
    .sort((a, b) => days[b].indexedAt.localeCompare(days[a].indexedAt))
    .slice(0, maxCatalogDays);
  return Object.fromEntries(kept.map((key) => [key, days[key]]));
}

function prunePending(pending: Record<string, PhotosCatalogPendingIndex>) {
  const keys = Object.keys(pending);
  if (keys.length <= maxCatalogDays) return pending;
  const kept = keys
    .sort((a, b) => pending[b].at.localeCompare(pending[a].at))
    .slice(0, maxCatalogDays);
  return Object.fromEntries(kept.map((key) => [key, pending[key]]));
}

const localDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** 렌더러에서 온 저장 목록 조회 입력. */
export const photosCatalogDayInput = z.object({
  localDate: localDateSchema,
  includeAssets: z.boolean().optional(),
});
/** 렌더러에서 온 선별 상태 입력. */
export const photosCatalogSelectInput = z.object({
  localDate: localDateSchema,
  assetIds: z.array(z.string().min(1).max(500)).min(1).max(500),
  state: z.enum(photoReviewStates),
});
/** 렌더러에서 온 현재 Photos 대조 입력. */
export const photosCatalogVerifyInput = z.object({ localDate: localDateSchema });

/**
 * 데스크톱 UI와 MCP가 같은 저장 상태를 본다: 둘 다 이 포트로
 * `photos-catalog.json`을 읽고 고친다. 사진 원본은 건드리지 않는다.
 */
export interface PhotosCatalogBridge {
  overview(): Promise<PhotosCatalogOverview>;
  day(input: {
    localDate: string;
    includeAssets?: boolean;
  }): Promise<PhotosCatalogDayView | null>;
  select(input: {
    localDate: string;
    assetIds: string[];
    state: PhotoReviewState;
  }): Promise<{ day: PhotosCatalogDayView; unknownAssetIds: string[] }>;
  /** 저장된 날짜를 현재 Photos와 다시 대조한다(필요하면 그 날짜를 다시 색인). */
  verify(input: { localDate: string }): Promise<PhotosCatalogDayView>;
}
