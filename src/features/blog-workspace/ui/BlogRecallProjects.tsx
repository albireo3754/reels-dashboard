import { useEffect, useState } from "react";
import type { WorkflowRun } from "../../../shared/workflow";
import type { ProgressSnapshot } from "../../../shared/project-progress";
import { recallRunsByProject } from "../model/recall-runs";
import { workflowCall } from "../../../shared/workflow-client";
import { RecallWorkspace } from "../../../shared/ui/RecallWorkspace";
import { Badge, Button, Notice } from "../../../shared/ui/primitives";

export function BlogRecallProjects({ active }: { active: boolean }) {
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [selected, setSelected] = useState<WorkflowRun>();
  const [dirty, setDirty] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!active || !window.reels?.workflow) return;
    let mounted = true;
    let reading = false;
    function refresh() {
      if (reading) return;
      reading = true;
      // The card's progress names the run the card and the blog list show; use the same one.
      const progress: Promise<ProgressSnapshot | null> =
        window.reels?.projects?.progress?.().catch(() => null) ?? Promise.resolve(null);
      void Promise.all([workflowCall("list") as Promise<{ runs: WorkflowRun[] }>, progress]).then(([{ runs }, snapshot]) => {
        if (!mounted) return;
        setRuns(recallRunsByProject(runs, new Map((snapshot?.progress ?? []).map((p) => [p.projectId, p]))));
        setUnavailable(false);
      }).catch(() => {
        if (mounted) setUnavailable(true);
      }).finally(() => { reading = false; });
    }
    refresh();
    const interval = window.setInterval(refresh, 5_000);
    window.addEventListener("focus", refresh);
    return () => {
      mounted = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [active]);

  if (selected?.task) {
    return (
      <section className="blog-recall-projects" aria-label={selected.title}>
        <header className="blog-recall-heading">
          <h3>{selected.title}</h3>
          <Button size="small" disabled={dirty} onClick={() => setSelected(undefined)}>
            메모 목록
          </Button>
        </header>
        <RecallWorkspace key={selected.task.taskId} runId={selected.runId}
          taskId={selected.task.taskId} onDirtyChange={setDirty} />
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
              <Button size="small" onClick={() => setSelected(run)}>기억 메모 열기</Button>
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
