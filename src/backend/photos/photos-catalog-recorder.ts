import type { Arguments, Asset, CommandMethod, GroupDetail, Groups, Inspection } from "../../domain/photos/native-protocol";
import type { PhotosCatalogStore } from "./photos-catalog";

/** groups.show/inspect의 자산을 저장 목록 상세로 줄인다. */
const catalogAssets = (assets: Asset[]) =>
  assets.map((asset) => ({
    id: asset.id,
    mediaKind: asset.mediaKind,
    ...(asset.publicFilename ? { publicFilename: asset.publicFilename } : {}),
    ...(asset.capturedAt ? { capturedAt: asset.capturedAt } : {}),
    ...(asset.mediaKind === "video"
      ? { durationSeconds: asset.durationSeconds }
      : {}),
  }));

/** 색인·그룹 조회 응답으로 촬영 목록(`photos-catalog.json`)을 채우고, 저장된 날짜를 현재 Photos와 대조한다. */
export class PhotosCatalogRecorder {
  /** 방금 색인한 날짜: groups.list 응답만으로는 날짜를 알 수 없을 때 쓴다. */
  private indexDate: string | undefined;

  constructor(
    private catalog: Pick<PhotosCatalogStore, "beginIndex" | "recordGroups" | "enrich">,
    private call: (method: CommandMethod, args: Arguments) => Promise<unknown>,
    private permission: () => Promise<string>,
  ) {}

  /** 기록 실패는 원래 Photos 호출 결과를 막지 않는다. */
  async record(method: CommandMethod, args: Arguments, result: unknown) {
    try {
      if (method === "sync") {
        const sync = result as { indexRunID: string; localDate: string };
        this.indexDate = sync.localDate;
        await this.catalog.beginIndex({
          localDate: sync.localDate,
          indexRunId: sync.indexRunID,
          permission: await this.permission(),
        });
        return;
      }
      if (method === "groups.list") {
        const groups = result as Groups;
        const localDate =
          args.date ?? groups.groups[0]?.localDate ?? this.indexDate;
        if (!localDate) return;
        this.indexDate = localDate;
        await this.catalog.recordGroups({
          localDate,
          indexRunId: groups.indexRunID,
          level: groups.level,
          groups: groups.groups,
        });
        return;
      }
      if (method === "groups.show") {
        const detail = result as GroupDetail;
        await this.catalog.enrich({
          localDate: detail.group.localDate,
          indexRunId: detail.indexRunID,
          assets: catalogAssets(detail.assets),
        });
        return;
      }
      if (method === "groups.inspect") {
        const inspection = result as Inspection;
        if (!this.indexDate) return;
        await this.catalog.enrich({
          localDate: this.indexDate,
          indexRunId: inspection.indexRunID,
          assets: catalogAssets(inspection.packet.assets),
        });
      }
    } catch (error) {
      console.warn(
        "[photos-catalog]",
        error instanceof Error ? error.message : error,
      );
    }
  }

  /**
   * 저장된 날짜를 현재 Photos와 대조한다. 그 날짜가 지금 메모리 색인이 아니면
   * 다시 색인한다(현재 날짜 색인을 바꾼다). 원본은 읽기만 한다.
   */
  async verifyDay(localDate: string) {
    const permission = await this.permission();
    let groups: Groups;
    try {
      groups = (await this.call("groups.list", {
        date: localDate,
        level: "fine",
      })) as Groups;
    } catch (error) {
      if (!/index-date-mismatch/.test(String(error))) throw error;
      const sync = (await this.call("sync", { date: localDate })) as {
        indexRunID: string;
      };
      this.indexDate = localDate;
      await this.catalog.beginIndex({
        localDate,
        indexRunId: sync.indexRunID,
        permission,
      });
      groups = (await this.call("groups.list", {
        date: localDate,
        level: "fine",
      })) as Groups;
    }
    return this.catalog.recordGroups({
      localDate,
      indexRunId: groups.indexRunID,
      permission,
      level: groups.level,
      groups: groups.groups,
    });
  }
}
