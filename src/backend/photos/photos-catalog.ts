import { errorMessage } from "../../shared/lib/errors";
import path from "node:path";
import { readdir, rename } from "node:fs/promises";
import { readJsonFile, writeJsonAtomic } from "../../shared/node/fs";
import {
  beginPhotosDayIndex,
  emptyPhotosCatalog,
  enrichPhotosDayAssets,
  linkPhotosAssetEdits,
  parsePhotosCatalog,
  photosCatalogActionCheck,
  photosCatalogOverview,
  photosDayView,
  recordPhotosDay,
  setPhotosReview,
  type PhotosCatalog,
  type PhotosCatalogActionCheck,
  type PhotosCatalogDayView,
  type PhotosCatalogOverview,
  type PhotoReviewState,
} from "../../domain/photos/photos-catalog";

/**
 * 앱 프로필의 `photos-catalog.json` 저장소.
 *
 * 모든 변경은 한 줄로 세워 읽고-고치고-원자적으로 쓰며, 사진 원본이나 Photos
 * 라이브러리는 건드리지 않는다. 읽지 못한 파일은 지우지 않고 옆으로 옮겨
 * 두고 빈 카탈로그로 시작한다(사용자 선택이 조용히 사라지지 않게 안내한다).
 */
export class PhotosCatalogStore {
  private queue: Promise<unknown> = Promise.resolve();
  private warning?: string;
  constructor(
    private root: string,
    private now: () => Date = () => new Date(),
  ) {}
  get file() {
    return path.join(this.root, "photos-catalog.json");
  }
  /** 테스트와 진단용: 마지막으로 읽지 못한 파일의 보관 경로. */
  get lastWarning() {
    return this.warning;
  }
  private async load(): Promise<PhotosCatalog> {
    try {
      return await readJsonFile(this.file, parsePhotosCatalog, emptyPhotosCatalog);
    } catch (error) {
      const aside = path.join(
        this.root,
        `photos-catalog.unreadable-${this.now().toISOString().replace(/[:.]/g, "-")}.json`,
      );
      await rename(this.file, aside).catch(() => {});
      this.warning = `Photos 촬영 목록 저장 파일을 읽지 못해 새로 시작해요. 읽지 못한 파일은 ${aside}에 보관했어요: ${
        errorMessage(error)
      }`;
      return emptyPhotosCatalog();
    }
  }
  /**
   * 사용자가 제외한 자산. 자동 동기화용이라 파일을 옮기거나 빈 목록으로 대신하지
   * 않는다. 읽지 못했거나 읽지 못해 옮겨 둔 파일이 있으면 던진다.
   */
  excludedAssetIds(): Promise<Set<string>> {
    const task = this.queue.then(async () => {
      if ((await readdir(this.root)).some((name) => name.startsWith("photos-catalog.unreadable-")))
        throw new Error("catalog-unreadable: 읽지 못해 옮겨 둔 촬영 목록이 있어요.");
      const catalog = await readJsonFile(this.file, parsePhotosCatalog, emptyPhotosCatalog);
      return new Set(
        Object.values(catalog.days).flatMap((day) =>
          Object.values(day.assets).flatMap((asset) => (asset.review === "excluded" ? [asset.assetId] : [])),
        ),
      );
    });
    this.queue = task.catch(() => {});
    return task;
  }
  /** 읽고-고치고-저장을 한 줄로 세운다. `mutate`가 돌려준 결과만 호출자에게 준다. */
  private async transact<T>(
    mutate: (catalog: PhotosCatalog) => {
      catalog: PhotosCatalog;
      result: T;
    },
    { write = true }: { write?: boolean } = {},
  ): Promise<T> {
    const task = this.queue.then(async () => {
      const catalog = await this.load();
      const applied = mutate(catalog);
      if (write) await writeJsonAtomic(this.file, applied.catalog, { mode: 0o600 });
      return applied.result;
    });
    this.queue = task.catch(() => {});
    return task;
  }
  overview(): Promise<PhotosCatalogOverview> {
    return this.transact(
      (catalog) => ({
        catalog,
        result: photosCatalogOverview(catalog, this.warning),
      }),
      { write: false },
    );
  }
  async day(
    localDate: string,
    { includeAssets = true }: { includeAssets?: boolean } = {},
  ): Promise<PhotosCatalogDayView | null> {
    return this.transact(
      (catalog) => {
        const day = catalog.days[localDate];
        return {
          catalog,
          result: day ? photosDayView(day, { includeAssets }) : null,
        };
      },
      { write: false },
    );
  }
  /** 색인 시작 표시. 그룹 목록이 오면 recordGroups가 하루 기록을 확정한다. */
  beginIndex(input: {
    localDate: string;
    indexRunId: string;
    permission: string;
  }): Promise<void> {
    return this.transact((catalog) => ({
      catalog: beginPhotosDayIndex(catalog, {
        ...input,
        now: this.now(),
      }),
      result: undefined,
    }));
  }
  recordGroups(input: {
    localDate: string;
    indexRunId: string;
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
  }): Promise<PhotosCatalogDayView> {
    return this.transact((catalog) => {
      const applied = recordPhotosDay(catalog, { ...input, now: this.now() });
      return {
        catalog: applied.catalog,
        result: photosDayView(applied.day, { includeAssets: false }),
      };
    });
  }
  enrich(input: {
    localDate: string;
    indexRunId: string;
    assets: Array<{
      id: string;
      mediaKind: "photo" | "video";
      publicFilename?: string;
      capturedAt?: string;
      durationSeconds?: number;
    }>;
  }): Promise<void> {
    return this.transact((catalog) => ({
      catalog: enrichPhotosDayAssets(catalog, { ...input, now: this.now() }),
      result: undefined,
    }));
  }
  select(input: {
    localDate: string;
    assetIds: string[];
    state: PhotoReviewState;
  }): Promise<{ day: PhotosCatalogDayView; unknownAssetIds: string[] }> {
    return this.transact((catalog) => {
      const applied = setPhotosReview(catalog, { ...input, now: this.now() });
      return {
        catalog: applied.catalog,
        result: {
          day: photosDayView(applied.day, { includeAssets: false }),
          unknownAssetIds: applied.unknownAssetIds,
        },
      };
    });
  }
  linkEdits(links: Array<{ assetId: string; editId: string }>): Promise<void> {
    if (!links.length) return Promise.resolve();
    return this.transact((catalog) => ({
      catalog: linkPhotosAssetEdits(catalog, { links, now: this.now() }).catalog,
      result: undefined,
    }));
  }
  /** 저장 목록으로 만든 계획을 실행하기 전에 현재 자산과 대조한다. */
  check(input: {
    indexRunId: string;
    groupId?: string;
    assetIds: string[];
  }): Promise<PhotosCatalogActionCheck> {
    return this.transact(
      (catalog) => ({
        catalog,
        result: photosCatalogActionCheck(catalog, input),
      }),
      { write: false },
    );
  }
}
