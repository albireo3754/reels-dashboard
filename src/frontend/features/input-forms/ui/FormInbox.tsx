import { useEffect, useState, useCallback } from "react";
import type { InputFormRecord } from "../../../../domain/workflow/input-forms";
import { errorMessage } from "../../../../shared/lib/errors";
import { workflowCall } from "../../../../middleware/ipc/workflow-client";
import { ExperienceForm } from "./ExperienceForm";
/** Every input form with its answers and results; `?form=<id>` selects one. */
export function FormInbox() {
  const [dirty, setDirty] = useState(false);
  // Leaving the window with typed, unsaved answers asks first.
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", guard);
    return () => removeEventListener("beforeunload", guard);
  }, [dirty]);
  const [forms, setForms] = useState<InputFormRecord[]>([]);
  const [selected, setSelected] = useState(
    new URLSearchParams(location.search).get("form") ?? "",
  );
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    const data = await workflowCall("forms-list", {});
    setForms(data.forms);
  }, []);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const data = await workflowCall("forms-list", {});
        if (active) setForms(data.forms);
      } catch (e) {
        if (active) setError(errorMessage(e));
      }
    };
    void load();
    const timer = setInterval(load, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  const record = forms.find((f) => f.formId === selected) ?? forms[0];
  return (
    <section className="input-form-page">
      <header>
        <h2>입력폼·답변·결과</h2>
        <p>대시보드와 Codex 세션이 같은 질문과 답변을 사용합니다.</p>
      </header>
      {error && <p role="alert">{error}</p>}
      <div className="input-form-columns">
        <aside aria-label="입력폼 목록">
          {forms.map((f) => (
            <button
              key={f.formId}
              disabled={dirty}
              aria-pressed={record?.formId === f.formId}
              onClick={() => setSelected(f.formId)}
            >
              <strong>{f.form.title}</strong>
              <small>
                {f.applications.length
                  ? "결과 있음"
                  : f.status === "submitted"
                    ? "제출됨"
                    : "답변 대기"}{" "}
                · {f.workflowRunId ? "대시보드 연결" : "세션에서 진행"}
              </small>
            </button>
          ))}
        </aside>
        <div className="input-form-detail">
          {record ? (
            <>
              <p>{record.projectId || "프로젝트 미지정"}</p>
              <ExperienceForm
                key={record.formId}
                record={record}
                onDirtyChange={setDirty}
                onSaved={refresh}
              />
            </>
          ) : (
            <p>
              아직 요청받은 입력폼이 없어요. 대시보드에서 준비하거나 Codex
              세션에서 폼을 보내면 여기에 나타납니다.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
