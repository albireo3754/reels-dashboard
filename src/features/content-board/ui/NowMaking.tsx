import { Badge, Section, SectionHeader } from "../../../shared/ui/primitives";
import { agoLabel, nowMakingWindowHours, type NowMakingItem } from "../model/now-making";
import { StageProgress } from "./ContentMediaCard";
import "./now-making.css";

/**
 * The few cards being made right now, above everything else on the dashboard: what it is,
 * where it stands, the one next thing to do and when it last moved. Hidden when nothing moved.
 * Items are list items, not articles: the board below keeps the one article per card.
 */
export function NowMaking({
  items,
  now = new Date(),
  onOpen,
  manuscriptIds,
  onOpenManuscript,
}: {
  items: readonly NowMakingItem[];
  now?: Date;
  manuscriptIds: ReadonlySet<string>;
  onOpenManuscript: (id: string) => void;
  onOpen?: (projectId: string) => void;
}) {
  if (!items.length) return null;
  return (
    <Section className="now-making" aria-labelledby="now-making-heading" data-testid="now-making">
      <SectionHeader
        level={2}
        title={<span id="now-making-heading">지금 제작 중 <span className="now-making-count">{items.length}</span></span>}
        description={`최근 ${nowMakingWindowHours / 24}일 안에 편집·내보내기·워크플로가 움직인 콘텐츠`}
      />
      <ol className="now-making-list">
        {items.map(({ project, state, outputs, lastActivity, progress }) => (
          <li key={project.id} className="now-making-card" aria-label={`제작 중: ${project.title}`} data-review={state.needsUserReview ? "" : undefined}>
              <header className="now-making-head">
                {outputs.map((o) => <Badge key={o} tone="primary">{o}</Badge>)}
                {state.needsUserReview && <Badge tone="warning">내 확인 필요</Badge>}
                <span className="ui-spacer" aria-hidden="true" />
                <time className="now-making-time" dateTime={lastActivity} title={new Date(lastActivity).toLocaleString()}>
                  {agoLabel(lastActivity, now)} 작업
                </time>
              </header>
              <h3 className="now-making-title">
                {onOpen ? (
                  <button type="button" className="now-making-open" onClick={() => onOpen(project.id)}>
                    {project.title || "제목 없음"}
                  </button>
                ) : (project.title || "제목 없음")}
              </h3>
              {manuscriptIds.has(project.id) && (
                <button type="button" className="small" onClick={() => onOpenManuscript(project.id)}>블로그 원고 열기</button>
              )}
              <StageProgress project={project} progress={progress} />
              <p className="now-making-next">
                <span className="now-making-label">다음 할 일</span>
                {project.nextAction || "다음 할 일을 적어 주세요."}
              </p>
          </li>
        ))}
      </ol>
    </Section>
  );
}
