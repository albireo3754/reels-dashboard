import { memo, useEffect, useId, useState } from "react";
import { workflowCall } from "../../../../middleware/ipc/workflow-client";
import { errorMessage } from "../../../../shared/lib/errors";
import { MarkdownView } from "../../../ui/MarkdownView";
import "./recall-workspace.css";

type Task = { runId: string; taskId: string };
type Note = { text: string; revision: string };
type Workspace = Note & { draft: string };

function RecallPhoto({ runId, taskId, imageKey, alt }: Task & {
  imageKey: string; alt: string;
}) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let mounted = true;
    void Promise.resolve()
      .then(() => workflowCall("recall-image", { runId, taskId, preview: decodeURIComponent(imageKey) }))
      .then(({ src }) => { if (mounted) setSrc(src); })
      .catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; };
  }, [runId, taskId, imageKey]);
  if (failed) return <span>사진을 열지 못했어요 ({alt}).</span>;
  return src ? <img src={src} alt={alt} loading="lazy" /> : null;
}

const RecallDraft = memo(function RecallDraft({ runId, taskId, draft }: Task & {
  draft: string;
}) {
  return (
    <MarkdownView renderLocalImage={(imageKey, alt) => (
      <RecallPhoto runId={runId} taskId={taskId} imageKey={imageKey} alt={alt} />
    )}>{draft}</MarkdownView>
  );
});

export function RecallWorkspace({ runId, taskId, onDirtyChange }: Task & {
  onDirtyChange: (dirty: boolean) => void;
}) {
  const noteId = useId();
  const [workspace, setWorkspace] = useState<Workspace>();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const dirty = workspace !== undefined && text !== workspace.text;

  useEffect(() => {
    let mounted = true;
    void workflowCall("recall-read", { runId, taskId }).then((result: Workspace) => {
      if (!mounted) return;
      setWorkspace(result);
      setText(result.text);
    }).catch((error) => { if (mounted) setError(errorMessage(error)); });
    return () => { mounted = false; };
  }, [runId, taskId]);

  useEffect(() => {
    onDirtyChange(dirty);
    function keepUnsavedNote(event: BeforeUnloadEvent) {
      if (dirty) event.preventDefault();
    }
    window.addEventListener("beforeunload", keepUnsavedNote);
    return () => {
      window.removeEventListener("beforeunload", keepUnsavedNote);
      onDirtyChange(false);
    };
  }, [dirty, onDirtyChange]);

  async function refresh() {
    if (dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      const result: Workspace = await workflowCall("recall-read", { runId, taskId });
      setWorkspace(result);
      setText(result.text);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!workspace || saving || !dirty) return;
    setSaving(true);
    setError("");
    try {
      const note: Note = await workflowCall("recall-save", {
        runId, taskId, text, revision: workspace.revision,
      });
      setWorkspace({ ...workspace, ...note });
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="workflow-recall" aria-label="블로그 기억 작업판">
      {error && <p role="alert">{error}</p>}
      {workspace ? (
        <div className="workflow-recall-panes">
          <section className="workflow-recall-draft" aria-label="긴 초안">
            <h3>긴 초안</h3>
            <RecallDraft runId={runId} taskId={taskId} draft={workspace.draft} />
          </section>
          <section className="workflow-recall-note">
            <label htmlFor={noteId}>기억 메모</label>
            <textarea id={noteId} value={text} maxLength={200_000} disabled={saving}
              onChange={(event) => setText(event.target.value)} />
            <div className="workflow-recall-actions">
              <button type="button" onClick={() => void save()} disabled={!dirty || saving}>메모 저장</button>
              <button type="button" onClick={() => void refresh()} disabled={dirty || saving}>저장된 메모 새로고침</button>
              <span role="status">{saving ? "저장 중…" : dirty ? "저장할 변경이 있어요" : "저장된 메모"}</span>
            </div>
          </section>
        </div>
      ) : !error && <p>작업판을 여는 중…</p>}
    </section>
  );
}
