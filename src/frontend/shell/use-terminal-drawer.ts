import { useCallback, useRef, useState } from "react";
import type { Project } from "../../domain/content/project";
import type { AgentPermission, AgentProvider, WorkbenchBridge } from "../../domain/workbench/workbench";
import type { DrawerMode } from "../features/dev-workspace";
import { useShortcut } from "../ui/shortcuts";

/** The terminal drawer and what other screens send to it: new sessions, inspected elements and a card. */
export function useTerminalDrawer(workbench?: WorkbenchBridge) {
  const [mode, setMode] = useState<DrawerMode>("closed");
  const [requestedSession, setRequestedSession] = useState("");
  const [project, setProject] = useState<Project | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [feedbackDrafts, setFeedbackDrafts] = useState<{ id: number; text: string; phase: "fix" }[]>([]);
  const feedbackSequence = useRef(0);
  const acknowledgeFeedback = useCallback(
    (id: number) => setFeedbackDrafts((drafts) => drafts.filter((draft) => draft.id !== id)),
    [],
  );
  const closeInspector = useCallback(() => setInspecting(false), []);
  const toggleInspector = () => setInspecting((active) => !active);
  // Arrives only from the dev desktop host (or the ?enabled=1 web fixture).
  useShortcut("inspectUi", toggleInspector);
  const showSession = (id: string) => {
    setRequestedSession(id);
    setMode("open");
  };
  return {
    mode,
    setMode,
    toggle: () => setMode((current) => (current === "open" ? "folded" : "open")),
    requestedSession,
    showSession,
    /** Starts an agent on a task and brings its session forward. */
    startSession: async (task: string, permission: AgentPermission, kind: AgentProvider) => {
      const session = await workbench!.start({ kind, phase: "implement", task, permission });
      showSession(session.id);
    },
    /** The card whose terminal dialog is open. */
    project,
    setProject,
    inspecting,
    toggleInspector,
    closeInspector,
    feedbackDraft: feedbackDrafts[0],
    addFeedback: (text: string) => {
      const id = ++feedbackSequence.current;
      setFeedbackDrafts((previous) => [...previous, { id, text, phase: "fix" }]);
      setInspecting(false);
      setMode("open");
    },
    acknowledgeFeedback,
  };
}
