import { OperationsPanel } from "../features/operations/OperationsPanel";
import { ProductionOverview } from "../../../packages/briefing/ui";
import { savedAgentPermission } from "../../domain/workbench/workbench";
import { readableTime } from "../../shared/lib/readable-time";
import { AutopilotToday } from "../features/after-work-autopilot";
import { BoardToolbar, NowMaking, defaultBoardQuery, projectTidyTask } from "../features/content-board";
import { TopicSelection } from "../features/topic-selection";
import { WeeklyGoals } from "../features/weekly-goals";
import { ProjectCard } from "../screens/projects/ProjectCard";
import { Empty, Icon } from "../ui/elements";
import type { Shell } from "./use-shell";

/** Beside the page title: how many cards are at each stage, and the way to add one. */
export function DashboardHeading({ shell: { readOnly, dashboard, board, status } }: { shell: Shell }) {
  const { totals } = dashboard;
  return (
    <>
      <div className="stats-grid ui-segmented" role="group" aria-label="진행 단계 요약">
        {(
          [
            ["진행 중", totals.active, "active"],
            ["검토 대기", totals.review, "review"],
            ["완료", totals.complete, "complete"],
          ] as const
        ).map(([name, value, stage]) => (
          <button
            key={stage}
            aria-label={`${name} 보기`}
            aria-pressed={board.query.stage === stage}
            onClick={() => board.change({ ...board.query, search: "", basis: "all", stage })}
          >
            {name}
            <span className="stat-count">{value}</span>
          </button>
        ))}
      </div>
      <span className="ui-spacer" aria-hidden="true" />
      <span className="ui-meta page-heading-meta">
        {readOnly ? "마지막 동기화" : "마지막 저장"} · {readableTime(dashboard.value.updatedAt)}
      </span>
      {!readOnly ? (
        <button className="primary" onClick={dashboard.editing.create} disabled={!!status.busy}>
          <Icon name="plus" />새 콘텐츠
        </button>
      ) : (
        <button className="secondary" onClick={dashboard.checkShared} disabled={!!status.busy}>
          현황 새로고침
        </button>
      )}
    </>
  );
}

export function DashboardNowMaking({ shell: { bridge, readOnly, dashboard, requests } }: { shell: Shell }) {
  return (
    <>
      {!readOnly && bridge.operations && <OperationsPanel api={bridge.operations} />}
      <NowMaking
        items={dashboard.nowMaking}
        manuscriptIds={dashboard.manuscriptIds}
        onOpenManuscript={requests.openManuscript}
        onOpen={
          !readOnly
            ? (id) => dashboard.open(id, (project) => !!project.production?.edits.some((e) => e.kind === "video"))
            : undefined
        }
      />
    </>
  );
}

/** The week's plan, then every card on the board. */
export function DashboardScreen({ shell }: { shell: Shell }) {
  const { bridge, readOnly, dashboard, planning } = shell;
  const { projects, updatedAt } = dashboard.value;
  return (
    <>
      {!readOnly && (
        <ProductionOverview
          weeklyGoals={
            <WeeklyGoals
              api={bridge.planning}
              projects={projects}
              revision={updatedAt}
              onPlanningSaved={planning.saved}
              onOpenProject={(id, channel) => dashboard.open(id, () => channel === "instagram")}
            />
          }
          topics={
            <TopicSelection
              projects={projects}
              revision={updatedAt}
              planningRevision={planning.revision}
              api={bridge.planning}
              onOpenProject={(id) => dashboard.open(id)}
              onDecide={dashboard.decideTopic}
            />
          }
          today={
            <AutopilotToday api={bridge.autopilot} revision={updatedAt} onOpenProject={(id) => dashboard.open(id)} />
          }
        />
      )}
      <ContentBoard shell={shell} />
    </>
  );
}

function ContentBoard({ shell }: { shell: Shell }) {
  const { bridge, readOnly, dashboard, board, requests, status, terminal } = shell;
  const { busy, run } = status;
  const all = dashboard.value.projects;
  const tidy = async () => {
    const { defaultProvider } = await bridge.workbench!.state();
    await terminal.startSession(projectTidyTask, savedAgentPermission(), defaultProvider);
  };
  return (
    <section className="content-section" aria-labelledby="board-heading">
      <h2 id="board-heading" className="ui-sr-only">
        {board.query.stage === "active" ? "진행 중인 작업" : "콘텐츠 보드"}
      </h2>
      {all.length > 0 && (
        <BoardToolbar
          query={board.query}
          onChange={board.change}
          count={board.projects.length}
          total={dashboard.totals.all}
          onTidy={!readOnly && bridge.workbench ? tidy : undefined}
        />
      )}
      {!all.length ? (
        <Empty
          title="첫 번째 이야기를 준비해볼까요?"
          actions={
            !readOnly && (
              <button className="library-callout" onClick={() => shell.setTab("library")}>
                <Icon name="library" />
                촬영 보관함에서 장면 고르기
              </button>
            )
          }
        >
          {readOnly
            ? "아직 공유된 콘텐츠가 없어요. 데스크톱에서 공유할 항목을 선택하고 현황을 동기화해주세요."
            : "촬영본을 고르거나 새 콘텐츠를 추가해서 시작해보세요."}
        </Empty>
      ) : !board.projects.length ? (
        <div className="board-no-results">
          <h3>조건에 맞는 콘텐츠가 없어요.</h3>
          <p>검색어를 줄이거나 진행 단계와 날짜 종류를 바꿔보세요.</p>
          <button
            className="secondary"
            onClick={() =>
              board.change({ ...defaultBoardQuery, stage: "all", sort: board.query.sort, view: board.query.view })
            }
          >
            전체 콘텐츠 다시 보기
          </button>
        </div>
      ) : (
        <div className={`project-grid ${board.query.view === "list" ? "board-list" : ""}`}>
          {board.projects.slice(0, board.limit).map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              progress={dashboard.runProgress.get(project.id)}
              onOpenManuscript={
                dashboard.manuscriptIds.has(project.id) ? () => requests.openManuscript(project.id) : undefined
              }
              onOpenRecall={bridge.mode === "desktop" ? requests.openRecall : undefined}
              bridge={bridge}
              readOnly={readOnly}
              busy={!!busy}
              onTerminal={!readOnly && bridge.mode === "desktop" ? () => terminal.setProject(project) : undefined}
              onEdit={() => dashboard.editing.start(project)}
              onReveal={
                bridge.revealResource
                  ? (path) => run("자료 위치 열기", () => bridge.revealResource!(project.id, path))
                  : undefined
              }
            />
          ))}
        </div>
      )}
      {board.projects.length > board.limit && (
        <div className="board-load-more">
          <small>
            {board.projects.length}개 중 {Math.min(board.limit, board.projects.length)}개 표시
          </small>
          <button className="secondary" onClick={board.showMore}>
            콘텐츠 더 보기 ({board.nextPage}개)
          </button>
        </div>
      )}
    </section>
  );
}
