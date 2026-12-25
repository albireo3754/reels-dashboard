import { useEffect, useRef } from "react";
import type { WorkflowRun } from "../../../domain/workflow/workflow";
import { RecallWorkspace } from "../../../shared/ui/RecallWorkspace";
import { Badge, Button, Notice } from "../../../shared/ui/primitives";

export function BlogRecallProjects({ runs, selected, dirty, unavailable, onSelect, onDirtyChange }: {
  runs: WorkflowRun[];
  selected?: WorkflowRun;
  dirty: boolean;
  unavailable: boolean;
  onSelect: (run?: WorkflowRun) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const board = useRef<HTMLElement>(null);
  const taskId = selected?.task?.taskId;
  // A project-list row opens the board above the list; bring it into view so the click shows a result.
  useEffect(() => {
    if (taskId) board.current?.scrollIntoView?.({ block: "start" });
  }, [taskId]);

  if (selected?.task) {
    return (
      <section ref={board} className="blog-recall-projects" aria-label={selected.title}>
        <header className="blog-recall-heading">
          <h3>{selected.title}</h3>
          <Button size="small" disabled={dirty} onClick={() => onSelect(undefined)}>
            메모 목록
          </Button>
        </header>
        <RecallWorkspace key={selected.task.taskId} runId={selected.runId}
          taskId={selected.task.taskId} onDirtyChange={onDirtyChange} />
      </section>
    );
  }

  if (!runs.length && !unavailable) return null;
  return (
    <section className="blog-recall-projects" aria-label="기억 메모 대기">
      <h3 className="blog-project-group-title">기억 메모 대기</h3>
      {unavailable && <Notice tone="warning">기억 작업 목록을 불러오지 못했어요.</Notice>}
      <ul className="ui-list blog-project-list" data-divided="">
        {runs.map((run) => (
          <li key={run.runId}>
            <article className="ui-row blog-project-row" aria-label={run.title}>
              <span className="ui-row-title">{run.title}</span>
              <Badge>메모 대기</Badge>
              <Button size="small" onClick={() => onSelect(run)}>기억 메모 열기</Button>
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
