import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DashboardBridge } from "../../middleware/ipc/contract";
import type { Dashboard, Project } from "../../domain/content/project";
import { emptyDashboard } from "../../domain/content/project";
import type { ProjectProgress } from "../../domain/content/project-progress";
import { isActiveState, projectState } from "../../domain/content/project-state";
import { publicationsSchema } from "../../domain/content/publications";
import { decidePitch, type PitchDecision } from "../../domain/content/topic-pitch";
import type { EditorSummary } from "../../domain/editing/editor";
import { errorMessage } from "../../shared/lib/errors";
import { localDate } from "../../shared/lib/format";
import { selectNowMaking } from "../features/content-board";
import type { ShellStatus } from "./use-shell-status";

/** How often visible cards re-read workflow progress (runs do not touch the card revision). */
const PROGRESS_REFRESH_MS = 10_000;

/**
 * The content cards: the saved dashboard, what is derived from it beside the cards (manuscripts, run progress,
 * edits), and the card that is open. The shell calls it once, so every screen shows the same revision.
 */
export function useDashboard({
  bridge,
  visible,
  status: { run, setError, setNotice },
}: {
  bridge: DashboardBridge;
  /** Whether the dashboard screen is showing; manuscripts are read only for it. */
  visible: boolean;
  status: ShellStatus;
}) {
  const [dashboard, setDashboard] = useState<Dashboard>(emptyDashboard);
  const { projects, updatedAt } = dashboard;

  const [manuscriptIds, setManuscriptIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!visible || !bridge.blog?.canonicalProjects || !bridge.blog.openCanonical) return;
    let active = true;
    void bridge.blog.canonicalProjects().then(
      (rows) => {
        if (active) setManuscriptIds(new Set(rows.filter((p) => p.manuscript !== false).map((p) => p.id)));
      },
      () => {
        if (active) setManuscriptIds(new Set());
      },
    );
    return () => {
      active = false;
    };
  }, [bridge.blog, visible, updatedAt]);

  const [runProgress, setRunProgress] = useState<ReadonlyMap<string, ProjectProgress>>(() => new Map());
  useEffect(() => {
    // Derived from workflow runs in the unified store. A run does not change the card's revision,
    // so besides card changes and the window returning, it is re-read every few seconds while
    // the window is visible (one local read; nothing runs while hidden).
    const load = () =>
      void bridge.projects?.progress?.().then(
        (snapshot) => setRunProgress(new Map((snapshot?.progress ?? []).map((p) => [p.projectId, p]))),
        () => {},
      );
    load();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") load();
    }, PROGRESS_REFRESH_MS);
    window.addEventListener("focus", load);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [bridge, updatedAt]);

  const [editSummaries, setEditSummaries] = useState<readonly EditorSummary[]>([]);
  useEffect(() => {
    // Edit save times decide what is "being made now"; re-read with the cards and when the window returns.
    const load = () => void bridge.editor?.list().then(setEditSummaries, () => {});
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [bridge, updatedAt]);
  const nowMaking = useMemo(
    () => selectNowMaking({ projects, edits: editSummaries, progress: runProgress }),
    [projects, editSummaries, runProgress],
  );

  useEffect(() => {
    let active = true;
    void bridge
      .loadDashboard()
      .then((d) => {
        if (active) setDashboard(d);
      })
      .catch((e) => {
        if (active) setError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [bridge, setError]);
  useEffect(() => bridge.onDashboardChanged?.(setDashboard), [bridge]);
  const refresh = useCallback(() => {
    void bridge
      .loadDashboard()
      .then(setDashboard)
      .catch((e) => setError(errorMessage(e)));
  }, [bridge, setError]);
  /** The read-only view's own button: the same read, with its result announced. */
  const checkShared = () =>
    run("공유 현황 확인", async () => {
      setDashboard(await bridge.loadDashboard());
      setNotice("최신 공유 현황을 확인했어요.");
    });

  const totals = useMemo(() => {
    const now = new Date();
    const states = projects.map((p) => projectState(p, now));
    return {
      all: projects.length,
      active: states.filter((s) => isActiveState(s.state)).length,
      review: states.filter((s) => s.state === "review").length,
      complete: states.filter((s) => s.state === "complete").length,
    };
  }, [projects]);

  /** The card in the record form, and the dashboard revision it was opened from. */
  const [editing, setEditing] = useState<Project | null>(null);
  const [editingRevision, setEditingRevision] = useState("");
  const edit = (project: Project) => {
    setEditingRevision(updatedAt);
    setEditing({ ...project });
  };
  const create = () =>
    edit({
      id: crypto.randomUUID(),
      title: "",
      date: localDate(),
      stage: "idea",
      nextAction: "",
      publicURL: "",
      shared: false,
    });
  const save = () =>
    run("콘텐츠 저장", async () => {
      if (!editing?.title.trim()) throw new Error("콘텐츠 제목을 입력해주세요.");
      if (editing.publicURL && !/^https?:\/\//.test(editing.publicURL))
        throw new Error("게시 링크는 HTTP 또는 HTTPS 주소를 입력해주세요.");
      const publications = publicationsSchema.safeParse(editing.publications ?? []);
      if (!publications.success)
        throw new Error(publications.error.issues[0]?.message ?? "채널별 게시 정보를 확인해주세요.");
      const value = { ...editing, title: editing.title.trim() };
      const next = {
        ...dashboard,
        updatedAt: new Date().toISOString(),
        projects: projects.some((p) => p.id === value.id)
          ? projects.map((p) => (p.id === value.id ? value : p))
          : [value, ...projects],
      };
      await bridge.saveDashboard(next, editingRevision);
      setDashboard(await bridge.loadDashboard());
      setEditing(null);
      setNotice("콘텐츠 진행 상태를 저장했어요.");
    });
  /** Another service (a card merge) already saved: show its result and close the form. */
  const finishEditing = (next: Dashboard, message: string) => {
    setDashboard(next);
    setEditing(null);
    setNotice(message);
  };
  /** Records a pick/drop on one pitch against the latest saved dashboard, so an open editor is never overwritten. */
  const decideTopic = async (projectId: string, pitchId: string, decision: PitchDecision) => {
    const current = await bridge.loadDashboard();
    const next = {
      ...current,
      updatedAt: new Date().toISOString(),
      projects: current.projects.map((p) =>
        p.id === projectId ? { ...p, pitches: decidePitch(p.pitches ?? [], pitchId, decision) } : p,
      ),
    };
    await bridge.saveDashboard(next, current.updatedAt);
    setDashboard(await bridge.loadDashboard());
  };

  /** The card in the reel work dialog, and where the focus returns when it closes. */
  const [reelWorkId, setReelWorkId] = useState<string>();
  const reelWorkOpener = useRef<HTMLElement | null>(null);
  /** Opens a card by id: the reel work dialog when `asReel` says so and media can be read, else the record form. */
  const open = (id: string, asReel: (project: Project) => boolean = () => false) => {
    const project = projects.find((p) => p.id === id);
    if (!project) return;
    if (bridge.contentMedia && asReel(project)) {
      reelWorkOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setReelWorkId(id);
      return;
    }
    edit(project);
  };

  return {
    value: dashboard,
    manuscriptIds,
    runProgress,
    nowMaking,
    totals,
    refresh,
    checkShared,
    decideTopic,
    open,
    editing: { project: editing, change: setEditing, start: edit, create, save, finish: finishEditing },
    reelWork: {
      project: projects.find((p) => p.id === reelWorkId),
      close: () => setReelWorkId(undefined),
      returnFocus: () => requestAnimationFrame(() => reelWorkOpener.current?.focus()),
    },
  };
}
