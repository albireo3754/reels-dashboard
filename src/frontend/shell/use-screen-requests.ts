import { useCallback, useEffect, useState } from "react";
import type { DashboardBridge } from "../../middleware/ipc/contract";
import type { CanonicalEditorTab } from "../../domain/blog/blog";
import type { EditRef } from "../../domain/content/production-project";
import type { CreditProvider } from "../../domain/credit/api-credit";
import type { EditorProject } from "../../domain/editing/editor";
import type { Tab } from "../screens/pages";
import type { ApiKeyRequest } from "../screens/settings/ApiKeyPanel";
import type { ShellStatus } from "./use-shell-status";

/**
 * What one screen, or the agent, asks another screen to open. The editor, card news and blog stay mounted, so a
 * request reaches them as a prop and the screen decides when to act on it.
 */
export function useScreenRequests(bridge: DashboardBridge, setTab: (tab: Tab) => void, run: ShellStatus["run"]) {
  const [editorProject, setEditorProject] = useState<EditorProject | null>(null);
  useEffect(
    () =>
      bridge.agent?.onProjectOpened((project) => {
        setEditorProject(project);
        setTab("editor");
      }),
    [bridge, setTab],
  );
  const [edit, setEdit] = useState<EditRef>();
  const [manuscript, setManuscript] = useState<CanonicalEditorTab>();
  // A card's 「기억 메모 열기」 opens that run's recall workbench in the blog tab.
  const [recall, setRecall] = useState<{ runId: string; sequence: number }>();
  const openRecall = useCallback(
    (runId: string) => {
      setRecall((previous) => ({ runId, sequence: (previous?.sequence ?? 0) + 1 }));
      setTab("blog");
    },
    [setTab],
  );
  // "API 키 없음" anywhere leads to that provider's field in the settings. The panel clears the request once it has
  // the focus, so opening the settings later does not move it.
  const [apiKeyRequest, setApiKeyRequest] = useState<ApiKeyRequest>();
  const openApiKey = useCallback(
    (provider: CreditProvider) => {
      setApiKeyRequest({ provider });
      setTab("settings");
    },
    [setTab],
  );
  const clearApiKeyRequest = useCallback(() => setApiKeyRequest(undefined), []);
  return {
    editorProject,
    setEditorProject,
    videoEdit: edit?.kind === "video" ? edit : undefined,
    cardNewsEdit: edit?.kind === "card-news" ? edit : undefined,
    openEdit: (next: EditRef) => {
      setEdit({ ...next });
      setTab(next.kind === "video" ? "editor" : "cards");
    },
    manuscript,
    openManuscript: (projectId: string) =>
      run("블로그 원고 열기", async () => {
        setManuscript(await bridge.blog!.openCanonical!(projectId));
        setTab("blog");
      }),
    recall,
    openRecall,
    apiKeyRequest,
    openApiKey,
    clearApiKeyRequest,
  };
}
