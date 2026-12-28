import "./style-order";
import { lazy, Suspense, useState } from "react";
import type { DashboardBridge } from "../../middleware/ipc/contract";
import { goToTab } from "../../shared/lib/keymap";
import { ApiCreditSidebar } from "../features/api-credit";
import { MediaExplorer } from "../features/content-board";
import { DevWorkspace, workbenchShortcutTarget } from "../features/dev-workspace";
import { ProjectGrouping } from "../features/project-grouping";
import { WorkspaceToolbar } from "../features/workspace-shell";
import { pages, type Tab } from "../screens/pages";
import { ProjectDialog } from "../screens/projects/ProjectDialog";
import { ProjectTerminalDialog } from "../screens/projects/ProjectTerminalDialog";
import { MobileBriefing } from "../screens/settings/MobileBriefing";
import { Icon } from "../ui/elements";
import { ShortcutHint } from "../ui/shortcuts";
import { MuseDialog } from "./MuseDialog";
import { bodiesAfterTerminal, bodiesBeforeTerminal, menuTabs, TabBodies, tabs } from "./tabs";
import { useShell, type Shell } from "./use-shell";
import { WorkflowHostNotice } from "./WorkflowHostNotice";
const UiInspector = lazy(() => import("../features/ui-inspector").then((m) => ({ default: m.UiInspector })));

/** The window around the screens: toolbar, menu, messages, terminal and the dialogs that open over any of them. */
export function App({ bridge }: { bridge: DashboardBridge }) {
  const shell = useShell(bridge);
  const { navigation, tab, readOnly, terminal, dashboard, apiCredits } = shell;
  const [museOpen, setMuseOpen] = useState(false);
  const menu = menuTabs(bridge).map((key): [Tab, string] => [key, pages[key].label]);
  // ⌘1-9 reach these screens through DevWorkspace (dev host only); the hint
  // asks the same rule DevWorkspace's handler does, from the lifted drawer mode.
  const screenHint = (index: number) => {
    const action = goToTab(index + 1);
    return bridge.workbench &&
      workbenchShortcutTarget({ mode: terminal.mode, screens: menu.length }, action)?.kind === "screen"
      ? action
      : undefined;
  };
  return (
    <div className="app-shell compact-shell" data-terminal={terminal.mode}>
      <WorkspaceToolbar
        desktop={typeof window.reels !== "undefined"}
        devBuild={window.reels?.devBuild === true}
        navigation={navigation}
        items={[...menu, ["settings", pages.settings.label]]}
        projects={dashboard.value.projects}
        onNavigate={(key) => shell.visit(key as Tab)}
        onJump={navigation.jump}
        settingsActive={tab === "settings"}
        inspecting={terminal.inspecting}
        onInspect={bridge.workbench ? terminal.toggleInspector : undefined}
        onMuse={bridge.mode === "desktop" && bridge.muse ? () => setMuseOpen(true) : undefined}
        terminal={terminal.mode}
        onTerminal={bridge.workbench ? terminal.toggle : undefined}
        onProject={!readOnly ? dashboard.editing.start : undefined}
      />
      {bridge.workbench && terminal.inspecting && (
        <Suspense fallback={null}>
          <UiInspector onClose={terminal.closeInspector} onFeedback={terminal.addFeedback} />
        </Suspense>
      )}
      <aside className="sidebar">
        <nav aria-label="주요 메뉴">
          {menu.map(([key, text], index) => (
            <button
              key={key}
              aria-label={text}
              className={`nav-item ${tab === key ? "active" : ""}`}
              aria-current={tab === key ? "page" : undefined}
              onClick={() => shell.visit(key)}
            >
              <Icon name={key} />
              <span>{text}</span>
              {key === "dashboard" && dashboard.totals.all > 0 && (
                <small aria-hidden="true">{dashboard.totals.all}</small>
              )}
              <ShortcutHint action={screenHint(index)} />
            </button>
          ))}
        </nav>
        {readOnly && (
          <p className="sidebar-mode" title="마지막 동기화된 내용을 보여드려요.">
            공유된 현황 · 읽기 전용
          </p>
        )}
        {bridge.mode === "desktop" && bridge.apiCredits && (
          <ApiCreditSidebar credits={apiCredits.credits} record={apiCredits.record} onConnect={shell.requests.openApiKey} />
        )}
      </aside>
      <main className={`main ${tab === "dashboard" ? "dashboard-home" : ""}`}>
        {bridge.mode === "demo" && (
          <p className="demo-banner" role="note">
            예시 데이터로 둘러보는 화면이에요 · 실제 Photos와 서버 데이터는
            바꾸지 않아요.
          </p>
        )}
        <div className="page-heading">
          <div className="shell-page-description">
            <h1>{pages[tab].title}</h1>
            <p>{pages[tab].description}</p>
          </div>
          {tabs[tab].heading?.(shell)}
        </div>
        {tabs[tab].aboveNotices?.(shell)}
        <WorkflowHostNotice />
        <ShellMessages shell={shell} />
        {tabs[tab].belowNotices?.(shell)}
        {/* One reader for both screens: it stays mounted between the dashboard and the settings. */}
        {!readOnly && bridge.mobileBriefing && (tab === "dashboard" || tab === "settings") && (
          <MobileBriefing bridge={bridge} compact={tab === "dashboard"} />
        )}
        <TabBodies order={bodiesBeforeTerminal} shell={shell} />
        {bridge.workbench && (
          <Suspense fallback={null}>
            <DevWorkspace
              api={bridge.workbench}
              requestedSessionId={terminal.requestedSession}
              feedbackDraft={terminal.feedbackDraft}
              onFeedbackApplied={terminal.acknowledgeFeedback}
              mode={terminal.mode}
              onModeChange={terminal.setMode}
              onNavigate={(index) => {
                const item = menu[index];
                if (item) shell.visit(item[0]);
              }}
              screens={menu.length}
              openSite={bridge.mobileBriefing?.open}
            />
          </Suspense>
        )}
        <TabBodies order={bodiesAfterTerminal} shell={shell} />
      </main>
      {bridge.mode === "desktop" && bridge.muse && (
        <MuseDialog api={bridge.muse} open={museOpen} onClose={() => setMuseOpen(false)} />
      )}
      <ProjectDialogs shell={shell} />
    </div>
  );
}

/** What the shell has to say on every screen: an unsupported helper, a failure, a result, work under way. */
function ShellMessages({ shell: { status, photosConnection, dashboard } }: { shell: Shell }) {
  const { busy, error, setError, notice, setNotice } = status;
  return (
    <>
      {!photosConnection.protocolOK && (
        <div className="alert error" role="alert">
          도우미 프로토콜 {photosConnection.status?.protocolVersion}은 지원하지 않아요. 앱과
          도우미 버전을 확인해주세요.
        </div>
      )}
      {/* An open record form shows the error itself. */}
      {error && !dashboard.editing.project && (
        <div className="alert error" role="alert">
          <span>
            <strong>작업을 완료하지 못했어요.</strong> {error}
          </span>
          <button className="icon-button small" aria-label="오류 닫기" title="닫기" onClick={() => setError("")}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {notice && (
        <div className="alert success" role="status">
          <Icon name="check" />
          <span>{notice}</span>
          <button className="icon-button small" aria-label="알림 닫기" title="닫기" onClick={() => setNotice("")}>
            <Icon name="close" />
          </button>
        </div>
      )}
      {busy && (
        <div className="working" role="status">
          <span className="spinner" aria-hidden="true" />
          {busy} 중…
        </div>
      )}
    </>
  );
}

/** The dialogs about one card: its agent terminal, its reel work and its record. */
function ProjectDialogs({ shell }: { shell: Shell }) {
  const { bridge, tab, setTab, terminal, status, dashboard, requests } = shell;
  const { editing, reelWork } = dashboard;
  const { projects } = dashboard.value;
  return (
    <>
      {terminal.project && (
        <ProjectTerminalDialog
          key={terminal.project.id}
          project={terminal.project}
          api={bridge.workbench}
          onClose={() => terminal.setProject(null)}
          onSettings={() => {
            terminal.setProject(null);
            setTab("settings");
          }}
          onStarted={(id) => {
            terminal.setProject(null);
            terminal.showSession(id);
          }}
        />
      )}
      {tab === "dashboard" && reelWork.project && (
        <MediaExplorer
          key={reelWork.project.id}
          project={reelWork.project}
          progress={dashboard.runProgress.get(reelWork.project.id)}
          bridge={bridge}
          onClose={() => {
            reelWork.close();
            reelWork.returnFocus();
          }}
          onOpenEdit={(edit) => {
            reelWork.close();
            requests.openEdit(edit);
          }}
        />
      )}
      {editing.project && (
        <ProjectDialog
          project={editing.project}
          onChange={editing.change}
          onCancel={() => editing.change(null)}
          onSave={editing.save}
          busy={!!status.busy}
          error={status.error}
        >
          {bridge.projects && projects.some((p) => p.id === editing.project!.id) && (
            <ProjectGrouping
              key={editing.project.id}
              api={bridge.projects}
              project={editing.project}
              dashboard={dashboard.value}
              disabled={
                !!status.busy ||
                JSON.stringify(editing.project) !== JSON.stringify(projects.find((p) => p.id === editing.project!.id))
              }
              onComplete={editing.finish}
            />
          )}
        </ProjectDialog>
      )}
    </>
  );
}
