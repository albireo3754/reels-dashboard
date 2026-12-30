import type { DatabaseSync } from "node:sqlite";
import { LocalStore } from "../storage/local-store";
import { migrationHolder, profileStore } from "../storage/unified-store";
import { outputChannelOfRun, runFactsOf } from "../../domain/content/project-progress";
import type { WorkflowRun } from "../../domain/workflow/workflow";
import { outputTargetList, targetOfChannel, type OutputTarget } from "../../domain/workflow/output-targets";

/**
 * The workflow runtime's view of the app profile: which cards exist, where forms live and where
 * each run's public record goes. Before the profile is migrated (no reels.sqlite) cards come
 * from dashboard.json, forms stay in runs.sqlite and nothing is recorded.
 */
export class ProjectRegistry {
  constructor(readonly profile: string) {}

  private store() {
    return profileStore(this.profile);
  }

  /**
   * Refuses while `reels store migrate --apply` is creating this profile's store: a server
   * started meanwhile would keep forms in the old runs.sqlite after the switch.
   */
  assertNotMigrating() {
    const pid = migrationHolder(this.profile);
    if (pid !== undefined)
      throw new Error(
        `STORE_MIGRATING: 통합 저장소 마이그레이션(pid ${pid})이 진행 중이에요. 끝난 뒤 워크플로 서버를 다시 시작해주세요.`,
      );
  }

  /** The run's card as the store records it; undefined before the store or for an unrecorded run. */
  ownerOf(runId: string): string | null | undefined {
    return this.store()?.runOwner(runId);
  }

  /** The run's target as the store records it (`relabel-run` changes it there); undefined when it has none. */
  targetOf(runId: string): OutputTarget | undefined {
    const channel = this.store()?.run(runId)?.channel;
    return channel ? targetOfChannel(channel) : undefined;
  }

  /** Run IDs the migration accepted as unreadable; the server leaves them out instead of failing. */
  acceptedMissingRuns(): Set<string> {
    return this.store()?.acceptedMissingRuns() ?? new Set();
  }

  /** Whether the profile already uses the unified store. */
  get unified() {
    return !!this.store();
  }

  private async exists(projectId: string) {
    const store = this.store();
    if (store) return store.projectExists(projectId);
    return (await new LocalStore(this.profile).load()).projects.some((p) => p.id === projectId);
  }

  /** A new run must belong to an existing card. */
  async assertRunProject(projectId: string | undefined) {
    if (!projectId?.trim())
      throw new Error("PROJECT_REQUIRED: 워크플로 run은 콘텐츠 카드에 속해야 해요. projectId를 지정해주세요.");
    if (!(await this.exists(projectId)))
      throw new Error(`PROJECT_NOT_FOUND: 콘텐츠 카드 ${projectId}가 없어요.`);
  }

  /** Starting a run is what labels a card, so a run never starts without its label. */
  assertRunTarget(target: OutputTarget | undefined) {
    if (!target)
      throw new Error(
        `TARGET_REQUIRED: 이 run이 무엇을 만드는지 target으로 정해주세요. 고를 수 있는 값: ${outputTargetList}`,
      );
  }

  /** A form may be created before its run; a projectId it names must exist. */
  async assertFormProject(raw: unknown) {
    const projectId = (raw as { projectId?: unknown } | null)?.projectId;
    if (typeof projectId === "string" && projectId.trim() && !(await this.exists(projectId)))
      throw new Error(`PROJECT_NOT_FOUND: 콘텐츠 카드 ${projectId}가 없어요.`);
  }

  /** The store connection forms are kept in, once the profile is migrated. */
  formsDb(): DatabaseSync | undefined {
    return this.store()?.db;
  }

  /** Writes the run's public record. The runtime calls this after every change it makes. */
  record(run: WorkflowRun) {
    this.store()?.recordRun(runFactsOf(run), {
      projectId: run.projectId,
      channel: outputChannelOfRun(run),
    });
  }
}
