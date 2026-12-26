import { useId, useRef, useState } from "react";
import type { DashboardBridge } from "../../../middleware/ipc/contract";
import type { Project } from "../../../domain/content/project";
import type { ClipUploadResult } from "../../../domain/publishing/clip-upload";
import { Button, Dialog, Notice } from "../../ui/primitives";

/**
 * 콘텐츠 카드의 hover 보조 동작(.project-actions)에서 여는 클립 업로드 묶음 다이얼로그.
 * 촬영 지도·메타데이터 분석과 같은 조용한 텍스트 버튼 + 공용 Dialog.
 */
export function ClipUploadControls({
  bridge,
  project,
}: {
  bridge: DashboardBridge;
  project: Project;
}) {
  const [open, setOpen] = useState(false);
  const [description, setDescription] = useState("");
  const [videoPath, setVideoPath] = useState("");
  const [coverPath, setCoverPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ClipUploadResult>();
  const opener = useRef<HTMLButtonElement>(null);
  const formId = useId();
  if (!bridge.clipUpload) return null;
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <>
      <button
        ref={opener}
        className="clip-upload-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        클립 업로드 묶음
      </button>
      {open && (
        <Dialog
          open
          onClose={close}
          className="clip-upload-dialog"
          aria-label={`${project.title} 클립 업로드 묶음`}
          title={`${project.title} · 클립 업로드 묶음`}
          closeLabel="클립 업로드 묶음 닫기"
          footer={
            <Button
              variant="primary"
              type="submit"
              form={formId}
              disabled={busy || !description.trim()}
            >
              {busy ? "묶음 만드는 중…" : "업로드 묶음 만들기"}
            </Button>
          }
        >
          <form
            id={formId}
            className="clip-upload-form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError("");
              setResult(undefined);
              try {
                const dashboard = await bridge.loadDashboard();
                const current = dashboard.projects.find(
                  (p) => p.id === project.id,
                );
                if (JSON.stringify(current) !== JSON.stringify(project))
                  throw new Error(
                    "프로젝트가 바뀌었어요. 새 자료 목록을 확인한 뒤 다시 만들어주세요.",
                  );
                setResult(
                  await bridge.clipUpload!.create({
                    projectId: project.id,
                    expectedUpdatedAt: dashboard.updatedAt,
                    description,
                    ...(videoPath ? { videoPath } : {}),
                    ...(coverPath ? { coverPath } : {}),
                  }),
                );
              } catch (error) {
                setError(String(error));
              } finally {
                setBusy(false);
              }
            }}
          >
            {(["video", "cover"] as const).map((kind) => (
              <label key={kind}>
                {kind === "video" ? "영상" : "표지"}
                <select
                  disabled={busy}
                  title="현재 전달본을 우선 사용해요. 후보가 여러 개면 직접 선택해주세요."
                  value={kind === "video" ? videoPath : coverPath}
                  onChange={(e) =>
                    (kind === "video" ? setVideoPath : setCoverPath)(
                      e.target.value,
                    )
                  }
                >
                  <option value="">현재 / 최신 출력 자동 선택</option>
                  {(project.resources ?? [])
                    .filter((r) =>
                      kind === "cover"
                        ? r.role === "cover"
                        : ["final", "draft"].includes(r.role),
                    )
                    .map((r) => (
                      <option key={r.path} value={r.path}>
                        {r.label} · {r.path.split("/").at(-1)}
                      </option>
                    ))}
                </select>
              </label>
            ))}
            <label>
              클립 설명
              <textarea
                value={description}
                maxLength={20000}
                rows={5}
                disabled={busy}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </form>
          {error && <Notice tone="danger">{error}</Notice>}
          {result && (
            <div role="status" className="clip-upload-result">
              <p>묶음을 만들었어요. 업로드 후 임시 폴더를 지워주세요.</p>
              <p className="resource-path">{result.directory}</p>
              <Button
                size="small"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(result.directory)
                    .catch((error) => setError(String(error)))
                }
              >
                폴더 경로 복사
              </Button>
              <ul>
                {Object.entries(result.files).map(([kind, file]) => (
                  <li key={kind}>
                    <span>
                      {file.path.split("/").at(-1)} ·{" "}
                      {file.bytes.toLocaleString()} bytes
                    </span>
                    <small className="resource-path">{file.path}</small>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
