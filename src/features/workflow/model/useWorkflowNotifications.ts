import { useEffect, useState, useCallback } from "react";

/** Switching the app tab keeps mounted editor drafts intact. The panel selects the run. */
/**
 * Opens a run in the workflow tab: from a desktop notification, or from `open` (a card's
 * progress line). `request` is what the workflow panel opens.
 */
export function useWorkflowNotifications(navigate: (tab: "workflow") => void) {
  const [request, setRequest] = useState<{ runId: string; sequence: number }>();
  const open = useCallback(
    (id: string) => {
      setRequest((previous) => ({
        runId: id,
        sequence: (previous?.sequence ?? 0) + 1,
      }));
      navigate("workflow");
    },
    [navigate],
  );
  useEffect(() => window.reels?.workflow?.onOpen?.(open), [open]);
  return { request, open };
}
