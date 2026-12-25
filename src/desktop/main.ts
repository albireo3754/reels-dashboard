import { documentBlogStyles } from "../backend/blog/blog-page-styles";
import { instagramCode } from "../domain/insights/instagram-insights";
import { blogPublishWebhook } from "../backend/blog/blog-publish-webhook";
import { progressSnapshot } from "../domain/content/project-progress";
import { blogBookingChecker } from "../backend/blog/scheduled-blog-publications";
import { AnalysisSelection } from "../backend/analysis/analysis-selection";
import { EditsAutomation } from "../engine/edits";
import { EditsNativeClient } from "../engine/native/edits-native";
import { publishInstagram } from "../backend/publishing/instagram-publish";
import { EditsFinalShare } from "../backend/publishing/edits-final-share";
import { EditsShareSession } from "./windows/edits-share-session";
import { constants as fsConstants, watch as watchFiles } from "node:fs";
import { CoverPreferencesStore } from "../backend/publishing/cover-preferences";
import { PlanningStore } from "../backend/planning/planning-store";
import { AutopilotStore, processAlive, processStartTime } from "../backend/autopilot/autopilot-store";
import { computeAutopilotView } from "../domain/autopilot/autopilot";
import { InstagramInsightsStore } from "../backend/insights/instagram-insights-store";
import { instagramConnectionInput } from "../domain/insights/instagram-insights";
import { YoutubeMetricsStore } from "../backend/insights/youtube-metrics-store";
import { emptyYoutubeState } from "../domain/insights/youtube-metrics";
import {InputFormWindows} from "./windows/input-form-window";
import { sha256Hex } from "../shared/node/hash";
import { ExecutionLogs } from "../shared/node/execution-logs";
import { CANONICAL_EDITOR_HELP_URL, DesktopCanonicalEditor } from "./windows/canonical-editor";
import { BlogResults } from "../backend/blog/blog-results";
import { demoMaterializer } from "../engine/native/demo-photos-materializer";
import { BlogComments } from "../backend/blog/blog-comments";
import { workflowRequest } from "../backend/workflow/client";
import { workflowAction, type WorkflowAction } from "../domain/workflow/workflow";
import { DesktopWorkflowHost } from "./lifecycle/workflow-host";
import { liveWindow, ShutdownSequence } from "./lifecycle/shutdown";
import { WorkflowNotifications } from "./lifecycle/workflow-notifications";
import { BlogExtractor } from "./windows/blog-extractor";
import { MediaAnalysis } from "../backend/analysis/media-analysis";
import { BlogLibrary } from "../backend/blog/blog-library";
import { runnersByKind, Scheduler, schedulerEnabled } from "../backend/scheduler/scheduler";
import { PhotosSync, PhotosSyncRunner } from "../backend/photos/photos-sync";
import { AsideRunner, asideEnv, resolveAsideBin } from "../backend/scheduler/scheduler-aside";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  shell,
  protocol,
  nativeImage,
  powerMonitor,
  Notification,
} from "electron";
import path from "node:path";
import { MuseChat } from "../backend/workbench/muse-chat";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import { syncSnapshot } from "../backend/briefing/sync";
import { ApiCreditGuard, apiCreditObservationInput } from "../backend/credit/api-credit";
import { createSuggestApi } from "../backend/blog/suggest-api";
import { callShortsSource } from "../backend/transcription/call-shorts";
import { MeetingNotes, meetingContext } from "../backend/transcription/meeting-notes";
import { callNotesPrefixSchema, recentNotesRecordings, withImportedCallNotes } from "../backend/transcription/notes-recordings";
import { transcribeEpisode, episodeFiles, episodeWorkDir } from "../backend/transcription/episode-transcription";
import { attachApiTranscript, apiFiles } from "../backend/transcription/episode-api-transcript";
import { isYoutubeEpisode, isEpisodeVideo } from "../domain/transcription/episode-transcription";
import { transcribeLocalCallRecordings } from "../engine/speech/call-shorts-local-stt";
import { Workbench, PREVIEW_URL } from "../backend/workbench/workbench";
import { TerminalSettingStore, resolveTerminalSetting } from "../backend/workbench/terminal-setting";
import { DEFAULT_KEYMAP, matchAction, type KeyAction } from "../shared/lib/keymap";
import { trustedIpcSender } from "../middleware/ipc/ipc-trust";
import {
  developmentModeEnabled,
  DEVELOPMENT_MODE_ARGUMENT,
} from "../domain/workbench/development-mode";
import { readMobileBriefingStatus } from "../backend/briefing/mobile-briefing";
import { installApplicationIdentity } from "./windows/application-identity";
import { installCli } from "../agent/cli/cli-install";
import { APP_NAME, DEV_BUILD_ARGUMENT, appDisplayName } from "./build-identity";
import { connectAgent } from "../agent/connect";
import { AgentSession } from "../domain/editing/agent-session";
import { ContentLibrary, BoardMedia } from "../backend/content";
import { ClipUpload } from "../backend/publishing/clip-upload";
import { ICloudDelivery } from "../backend/publishing/icloud-delivery";
import { ICloudDownload } from "../backend/publishing/icloud-download";
import { GifConverter } from "../engine/gif";
import { SLOWMO_DEFAULT_SPEED } from "../domain/editing/slowmo";
import { SlowmoService } from "../engine/slowmo";
import type { DriveStatus, DriveVolume } from "../domain/publishing/icloud-download";
import { icloudStatusInput, type ICloudUploadStatus } from "../domain/publishing/icloud-delivery";
import { EditorService, type BundleAsset, type MaterializedMedia, type PhotosDayScan } from "../backend/editing/reels";
import { RouteLibrary } from "../backend/photos/route-library";
import { CardNewsService } from "../backend/editing/card-news";
import type { EditorBridge } from "../domain/editing/editor";
import { NativeClient, validateRequest } from "../engine/native/photosindex";
import { PhotosCatalogStore } from "../backend/photos/photos-catalog";
import {
  photosCatalogDayInput,
  photosCatalogSelectInput,
  photosCatalogVerifyInput,
} from "../domain/photos/photos-catalog";
import {
  LocalStore,
  resolveGrantedFile,
  safeDocumentName,
} from "../backend/storage/local-store";
import { toSnapshot } from "../domain/content/data";
import type {
  Arguments,
  CommandMethod,
  Groups,
  GroupDetail,
  Inspection,
  Status,
} from "../domain/photos/native-protocol";
import { createDemoBridge } from "../middleware/ipc/demo/demo";
if (process.env.REELS_USER_DATA)
  app.setPath("userData", path.resolve(process.env.REELS_USER_DATA));
app.setName(APP_NAME);
// Unpackaged source builds show "Reels Dashboard Dev". Pin the userData path
// resolved under the original name first so the rename never moves app data
// or the single-instance lock.
const displayName = appDisplayName(app.isPackaged);
if (displayName !== APP_NAME) {
  const userData = app.getPath("userData");
  app.setName(displayName);
  app.setPath("userData", userData);
}
const backgroundQA = process.env.REELS_BACKGROUND_QA === "1";
if (backgroundQA && process.platform === "darwin")
  app.setActivationPolicy("accessory");
protocol.registerSchemesAsPrivileged([
  {
    scheme: "reels-media",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
let window: BrowserWindow;
/**
 * Host-scope actions (HOST_ACTIONS) are matched here in the main process, not by
 * a renderer keydown listener as upstream workdesk does: the cross-origin preview
 * iframe, the blog tab's embedded editor and xterm hold keyboard focus, so the top
 * renderer would never see these keys. Only the trusted top renderer receives the
 * action name; renderer-scope actions are left to it.
 */
function forwardHostShortcuts(
  contents: Electron.WebContents,
  send: (action: KeyAction) => void,
) {
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const action = matchAction(
      DEFAULT_KEYMAP,
      {
        code: input.code,
        metaKey: input.meta,
        ctrlKey: input.control,
        altKey: input.alt,
        shiftKey: input.shift,
        isComposing: input.isComposing,
      },
      "host",
    );
    if (!action) return;
    // Suppress native menu/iframe/xterm handling and key-repeat duplication.
    event.preventDefault();
    if (!input.isAutoRepeat) send(action);
  });
}
const fixture = process.env.REELS_DEMO === "1";
// QA only: Photos calls use the demo library while the rest of the app (agent
// MCP, store, editor) stays real. It needs an explicit QA profile
// (REELS_USER_DATA) so synthetic media never reaches the default profile.
const photosDemo =
  fixture ||
  (process.env.REELS_PHOTOS_DEMO_QA === "1" && !!process.env.REELS_USER_DATA);
const grants = new Set<string>();
const imageGrants = new Set<string>();
const destinations = new Set<string>();
if (app.requestSingleInstanceLock()) {
  void awaitReady();
} else {
  app.quit();
}
async function awaitReady() {
  await app.whenReady();
  const root = app.getPath("userData");
  const logs = new ExecutionLogs(root);
  const store = new LocalStore(root);
  await store.initialize();
  const terminalSettings = new TerminalSettingStore(root);
  // The settings toggle (or REELS_DEV_MODE=1) turns the terminal workspace on for this run.
  const developmentMode =
    developmentModeEnabled(process.env) || (await terminalSettings.get());
  const nativeRoot = app.isPackaged
    ? path.join(process.resourcesPath, "native")
    : path.join(app.getAppPath(), "native/photosindex/.build");
  const nativeBinary = path.join(
    nativeRoot,
    "PhotosIndex.app/Contents/MacOS/PhotosIndex",
  );
  const binaryFingerprint = await readFile(nativeBinary)
    .then((b) => sha256Hex(b))
    .catch(() => "missing");
  const socket = path.join(
    os.tmpdir(),
    `reels-${process.getuid?.() ?? 0}-${sha256Hex(root + "|" + nativeRoot + "|" + binaryFingerprint)
      .slice(0, 12)}.sock`,
  );
  const native = new NativeClient({
    cli: path.join(nativeRoot, "photosindex"),
    app: path.join(nativeRoot, "PhotosIndex.app"),
    socket,
    support: path.join(root, "native"),
    exportRoot: process.env.PHOTOSINDEX_EXPORT_ROOT,
  });
  const editsNative = new EditsNativeClient(app.isPackaged
    ? path.join(process.resourcesPath, "native/editsax")
    : path.join(app.getAppPath(), "native/editsax/.build/editsax"));
  const edits = new EditsAutomation(editsNative);
  const demo = createDemoBridge();
  const agentSession = new AgentSession();
  const inputForms = new InputFormWindows(backgroundQA);
  // One API credit for every paid feature (apiCreditFeatures), so reservations stay serialized.
  const creditGuard = new ApiCreditGuard(root);
  // Embedded workflow server: started before anything reads REELS_WORKFLOW_URL.
  const workflowHost = new DesktopWorkflowHost({
    webRoot: path.join(app.getAppPath(), "dist"),
    profile: app.getPath("userData"),
    openForm: (formId) => inputForms.open({ formId }),
    suggestApi: createSuggestApi(creditGuard),
  });
  const workflowStatus = await workflowHost.start();
  if (workflowStatus.message)
    console.warn(`Workflow server (${workflowStatus.state}): ${workflowStatus.message}`);
  const requestWorkflow = (action: WorkflowAction, input?: unknown) =>
    workflowHost.request(() => workflowRequest(action, input));
  let closeAgent: (() => Promise<void>) | undefined;
  const emit = (name: string, value: unknown) => {
    if (window && !window.isDestroyed()) window.webContents.send(name, value);
  };
  const workflowToasts = new Set<Notification>();
  const workflowNotifications = new WorkflowNotifications({
    enabled: !backgroundQA && !fixture,
    list: () => requestWorkflow("list"),
    isActive: () => !!window && !window.isDestroyed() && window.isVisible() && window.isFocused(),
    setBadge: (count) => { app.setBadgeCount(count); },
    // The app has no run screen: a click brings the window forward (progress shows on the card).
    open: () => showWindow(),
    notify: (notice, count, onClick) => {
      if (!Notification.isSupported()) return;
      const state = notice.status === "completed" ? "완료" : notice.status === "interrupted" ? "중단" : "실패";
      const toast = new Notification({
        title: count > 1 ? `워크플로 ${count}건 상태 변경` : `워크플로 ${state}`,
        body: notice.title.replace(/[\r\n\t]/g, " ").slice(0, 160),
        silent: true,
      });
      workflowToasts.add(toast);
      toast.once("click", onClick);
      toast.once("close", () => workflowToasts.delete(toast));
      toast.show();
    },
  });
  const workbench = developmentMode
    ? new Workbench(root, (event) => emit("workbench:event", event))
    : undefined;
  let workbenchError: unknown;
  if (workbench) {
    try {
      await workbench.initialize(
        app.isPackaged
          ? path.join(os.homedir(), "side/reels-dashboard")
          : app.getAppPath(),
      );
    } catch (error) {
      workbenchError = error;
    }
  }
  const contentLibrary = new ContentLibrary(store, (value) =>
    emit("dashboard:changed", value),
    async () => [
      ...(await editorService.list()).map(p => ({ kind: "video" as const, id: p.id, title: p.name })),
      ...(await cardNews.list()).map(p => ({ kind: "card-news" as const, id: p.id, title: p.title })),
    ],
    path.resolve(process.env.PHOTOSINDEX_EXPORT_ROOT ?? path.join(os.homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Naver Clip")),
  );
  const routeLibrary = new RouteLibrary(contentLibrary);
  const blogs = new BlogLibrary(store, contentLibrary);
  // QA only: with REELS_QA_STUBBED_DIALOGS=1 a background-QA spec that stubbed
  // dialog.showMessageBoxSync reaches the real unsaved-change dialog branches.
  const canonicalEditor = new DesktopCanonicalEditor(
    root,
    path.join(app.getAppPath(), "dist"),
    backgroundQA && process.env.REELS_QA_STUBBED_DIALOGS !== "1",
  );
  const blogResults = new BlogResults(store, () => emit("blog:results-changed", null));
  const blogComments = new BlogComments(store);
  // Built-in schedules (docs/scheduler.md). A failure to open its database never stops the app.
  let scheduler: Scheduler | undefined;
  if (schedulerEnabled(process.env)) {
    try {
      const home = os.homedir();
      scheduler = new Scheduler({
        root,
        runner: runnersByKind({
          aside: new AsideRunner({
            root,
            asideBin: resolveAsideBin(process.env, home),
            skillsDir: path.join(home, ".aside/u/0/skills/user"),
            reelsCli: path.join(home, ".local/bin/reels"),
            env: asideEnv(process.env, home),
            comments: blogComments,
            logs,
          }),
          // Created below; no run starts before scheduler.start().
          "photos-sync": {
            start: (context) => new PhotosSyncRunner(photosSync).start(context),
            stopSession: async () => {},
            stopOrphan: async () => {},
          },
        }),
        notify: (notice) => {
          if (Notification.isSupported()) new Notification({ title: notice.title, body: notice.body, silent: true }).show();
        },
      });
    } catch (error) {
      console.warn("[scheduler] unavailable:", error instanceof Error ? error.message : error);
    }
  }
  const schedulerRuns = () => scheduler?.running() ?? 0;
  const blogExtractor = new BlogExtractor({
    store,
    viewerAssets: path.join(app.getAppPath(), "dist-electron/blog-restore-viewer"),
    register: (directory) => blogResults.register(directory),
    preview: (id) => blogResults.preview(id),
    progress: (event) => emit("blog:extract-progress", event),
  });
  // Shared by the Blog tab and MCP; counted as an active operation so quitting waits for it.
  const extractBlog = async (input: unknown) => {
    activeOperations++;
    try {
      return await blogExtractor.extract(input);
    } finally {
      activeOperations--;
    }
  };
  const analysis = new MediaAnalysis(
    store,
    contentLibrary,
    app.isPackaged
      ? path.join(process.resourcesPath, "editor-runtime")
      : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"),
    logs,
  );
  const coverPreferences = new CoverPreferencesStore(root);
  const planning = new PlanningStore(root);
  const instagramInsights = new InstagramInsightsStore(root, undefined, () => emit("instagram:changed", null));
  watchFiles(root, { persistent: false }, (_event, file) => {
    if (String(file) === "instagram-history.json") instagramInsights.clearError();
    if (["instagram-history.json", "instagram-connection.json", "instagram-collection.lock"].includes(String(file)))
      emit("instagram:changed", null);
  });
  const youtubeMetrics = new YoutubeMetricsStore(root);
  // Test fixtures never read the real credential or channel.
  const youtube = {
    get: (input?: unknown) => (fixture ? Promise.resolve(emptyYoutubeState()) : youtubeMetrics.get(input ?? {})),
    refresh: () => (fixture ? Promise.resolve(emptyYoutubeState()) : youtubeMetrics.refresh()),
    setWatch: (watch: unknown) => (fixture ? Promise.resolve(emptyYoutubeState()) : youtubeMetrics.setWatch(watch)),
  };
  const refreshInstagramInsights = () => fixture ? demo.instagramInsights!.refresh() : instagramInsights.startRefresh();
  const clipUpload = new ClipUpload(contentLibrary, async bytes => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes));
    if (image.isEmpty()) throw new Error("UPLOAD_COVER_INVALID: 표지 이미지를 읽지 못했어요.");
    return image.toJPEG(95);
  });
  const gifConverter = new GifConverter(
    app.isPackaged
      ? path.join(process.resourcesPath, "editor-runtime")
      : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"),
    logs,
  );
  const convertGif = async (input: unknown) => {
    activeOperations++;
    try { return await gifConverter.convert(input); }
    finally { activeOperations--; }
  };
  const slowmo = new SlowmoService(
    path.join(
      app.isPackaged
        ? path.join(process.resourcesPath, "editor-runtime")
        : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"),
      "bin/reels-slowmo",
    ),
    logs,
  );
  const createClipBundle = async (input: unknown) => {
    agentSession.assertWritable();
    activeOperations++;
    try { return await clipUpload.create(input); }
    finally { activeOperations--; }
  };
  const downloads = new ICloudDownload({
    home: os.homedir(), userData: root, root: path.join(os.homedir(), "Library/Mobile Documents/com~apple~CloudDocs"),
    provider: {
      inspect: file => native.request("icloud.download.inspect", { path: file }, 15_000) as Promise<DriveStatus>,
      request: (file, identity) => native.request("icloud.download.request", { path: file, ...identity }, 15_000) as Promise<DriveStatus>,
      volume: file => native.request("icloud.volume.inspect", { path: file }, 15_000) as Promise<DriveVolume>,
    },
  });
  const icloudDelivery = new ICloudDelivery(
    contentLibrary,
    path.resolve(process.env.PHOTOSINDEX_EXPORT_ROOT ?? path.join(os.homedir(), "Library/Mobile Documents/com~apple~CloudDocs/Naver Clip")),
    paths => native.request("icloud.status", { paths: JSON.stringify(paths) }) as Promise<ICloudUploadStatus>,
    path.join(root,"outbound-history"),
  );
  // Read-only group membership for the Photos bundle import.
  const photosGroupAssets = async (selection: {
    groupID: string;
    indexRunID: string;
  }) => {
    const args = { id: selection.groupID, "index-run": selection.indexRunID };
    const detail = (await (photosDemo
      ? demo.request("groups.show", args)
      : native.request("groups.show", args))) as {
      indexRunID: string;
      assets: BundleAsset[];
    };
    if (detail.indexRunID !== selection.indexRunID)
      throw new Error("stale-index-run: 날짜를 다시 색인하고 그룹을 다시 조회해주세요.");
    return detail.assets;
  };
  /**
   * 여러 날짜의 촬영 목록·선별 상태. UI와 MCP가 같은 `photos-catalog.json`을
   * 보고, 색인·그룹 조회 응답에서 자동으로 채운다. 기록 실패는 원래 Photos
   * 호출 결과를 막지 않는다.
   */
  const photosCatalog = new PhotosCatalogStore(root);
  const photosCall = (method: CommandMethod, args: Arguments) =>
    photosDemo ? demo.request(method, args) : native.request(method, args);
  const photosPermission = async () =>
    ((await photosCall("status", {})) as Status).permission;
  /** 방금 색인한 날짜: groups.list 응답만으로는 날짜를 알 수 없을 때 쓴다. */
  let photosIndexDate: string | undefined;
  /** groups.show/inspect의 자산을 저장 목록 상세로 줄인다. */
  const catalogAssets = (
    assets: Array<{
      id: string;
      mediaKind: "photo" | "video";
      publicFilename?: string;
      capturedAt?: string;
      durationSeconds: number;
    }>,
  ) =>
    assets.map((asset) => ({
      id: asset.id,
      mediaKind: asset.mediaKind,
      ...(asset.publicFilename ? { publicFilename: asset.publicFilename } : {}),
      ...(asset.capturedAt ? { capturedAt: asset.capturedAt } : {}),
      ...(asset.mediaKind === "video"
        ? { durationSeconds: asset.durationSeconds }
        : {}),
    }));
  const recordPhotosCatalog = async (
    method: CommandMethod,
    args: Arguments,
    result: unknown,
  ) => {
    try {
      if (method === "sync") {
        const sync = result as { indexRunID: string; localDate: string };
        photosIndexDate = sync.localDate;
        await photosCatalog.beginIndex({
          localDate: sync.localDate,
          indexRunId: sync.indexRunID,
          permission: await photosPermission(),
        });
        return;
      }
      if (method === "groups.list") {
        const groups = result as Groups;
        const localDate =
          args.date ?? groups.groups[0]?.localDate ?? photosIndexDate;
        if (!localDate) return;
        photosIndexDate = localDate;
        await photosCatalog.recordGroups({
          localDate,
          indexRunId: groups.indexRunID,
          level: groups.level,
          groups: groups.groups,
        });
        return;
      }
      if (method === "groups.show") {
        const detail = result as GroupDetail;
        await photosCatalog.enrich({
          localDate: detail.group.localDate,
          indexRunId: detail.indexRunID,
          assets: catalogAssets(detail.assets),
        });
        return;
      }
      if (method === "groups.inspect") {
        const inspection = result as Inspection;
        if (!photosIndexDate) return;
        await photosCatalog.enrich({
          localDate: photosIndexDate,
          indexRunId: inspection.indexRunID,
          assets: catalogAssets(inspection.packet.assets),
        });
      }
    } catch (error) {
      console.warn(
        "[photos-catalog]",
        error instanceof Error ? error.message : error,
      );
    }
  };
  /**
   * 저장된 날짜를 현재 Photos와 대조한다. 그 날짜가 지금 메모리 색인이 아니면
   * 다시 색인한다(현재 날짜 색인을 바꾼다). 원본은 읽기만 한다.
   */
  const verifyPhotosCatalogDay = async (localDate: string) => {
    const permission = await photosPermission();
    let groups: Groups;
    try {
      groups = (await photosCall("groups.list", {
        date: localDate,
        level: "fine",
      })) as Groups;
    } catch (error) {
      if (!/index-date-mismatch/.test(String(error))) throw error;
      const sync = (await photosCall("sync", { date: localDate })) as {
        indexRunID: string;
      };
      photosIndexDate = localDate;
      await photosCatalog.beginIndex({
        localDate,
        indexRunId: sync.indexRunID,
        permission,
      });
      groups = (await photosCall("groups.list", {
        date: localDate,
        level: "fine",
      })) as Groups;
    }
    return photosCatalog.recordGroups({
      localDate,
      indexRunId: groups.indexRunID,
      permission,
      level: groups.level,
      groups: groups.groups,
    });
  };
  const demoMedia = demoMaterializer({
    supportRoot: path.join(root, "native"),
    ffmpeg: path.join(
      app.isPackaged
        ? path.join(process.resourcesPath, "editor-runtime")
        : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"),
      "bin/ffmpeg",
    ),
    assets: async () =>
      ((await demo.request("groups.show", {})) as { assets: BundleAsset[] }).assets,
  });
  const editorService = new EditorService({
    logs,
    dashboardChanged: (value) => emit("dashboard:changed", value),
    root,
    store,
    runtime: app.isPackaged
      ? path.join(process.resourcesPath, "editor-runtime")
      : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"),
    chooseVideo: async () => {
      const result = await dialog.showOpenDialog(window, {
        properties: ["openFile"],
        filters: [{ name: "영상", extensions: ["mov", "mp4", "m4v"] }],
      });
      return result.canceled ? null : result.filePaths[0];
    },
    chooseCoverSource: async () => {
      const result = await dialog.showOpenDialog(window, {
        title: "표지용 원본 선택",
        properties: ["openFile"],
        filters: [
          {
            name: "표지 원본 (영상·이미지)",
            extensions: ["mov", "mp4", "m4v", "png", "jpg", "jpeg", "webp"],
          },
          { name: "영상", extensions: ["mov", "mp4", "m4v"] },
          { name: "이미지", extensions: ["png", "jpg", "jpeg", "webp"] },
        ],
      });
      return result.canceled ? null : result.filePaths[0];
    },
    chooseOutput: async (name) => {
      const result = await dialog.showSaveDialog(window, {
        defaultPath: name,
        filters: name.endsWith(".png")
          ? [{ name: "카드 이미지", extensions: ["png"] }]
          : [{ name: "영상", extensions: ["mov", "mp4"] }],
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
    materialize: async (selection) =>
      (await native.request("editor.materialize", {
        id: selection.groupID,
        "index-run": selection.indexRunID,
        "asset-id": selection.assetID,
      })) as { sourcePath: string },
    materializeMedia: async (selection) =>
      photosDemo
        ? demoMedia(selection)
        : ((await native.request("media.materialize", {
            id: selection.groupID,
            "index-run": selection.indexRunID,
            "asset-id": selection.assetID,
          })) as MaterializedMedia),
    groupAssets: photosGroupAssets,
    reveal: (file) => shell.showItemInFolder(file),
    changed: (project) => emit("agent:project-changed", project),
    catalogEdits: (links) => {
      void photosCatalog.linkEdits(links).catch((error) =>
        console.warn(
          "[photos-catalog] 편집 연결 기록",
          error instanceof Error ? error.message : error,
        ),
      );
    },
    renderStarted: (job) => emit("agent:render-started", job),
  });
  // Daily Photos sync (docs/photos-sync.md): one day at a time, apart from the current date index.
  const photosSync = new PhotosSync({
    root,
    editor: editorService,
    excluded: () => photosCatalog.excludedAssetIds(),
    dashboard: () => store.load(),
    changed: () => emit("photos-sync:changed", null),
    photos: photosDemo
      ? {
          permission: photosPermission,
          // The demo library holds one visit, shown as today's.
          scan: async (date) => {
            const { assets } = (await demo.request("groups.show", {})) as GroupDetail;
            const today = date === new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
            return {
              date,
              assets: today ? assets.map((a) => ({ id: a.id, mediaKind: a.mediaKind, capturedAt: a.capturedAt, publicFilename: a.publicFilename, isScreenshot: a.id === "demo-asset-3" })) : [],
              groups: today ? [{ start: assets[0]?.capturedAt, end: assets.at(-1)?.capturedAt, assetIDs: assets.map((a) => a.id) }] : [],
            };
          },
          materialize: ({ assetId }) => demoMedia({ assetID: assetId }),
        }
      : backgroundQA
        ? null
        : {
            permission: photosPermission,
            scan: async (date) => (await native.request("library.scan", { date })) as PhotosDayScan,
            materialize: async ({ date, assetId, reserveBytes }) =>
              (await native.request("library.materialize", {
                date,
                "asset-id": assetId,
                "reserve-bytes": String(reserveBytes),
              })) as MaterializedMedia,
          },
  });
  const runPreview = promisify(execFile);
  const mediaRuntime = app.isPackaged
    ? path.join(process.resourcesPath, "editor-runtime")
    : path.join(app.getAppPath(), "native/editor-engine/.build/runtime");
  const boardMedia = new BoardMedia(
    contentLibrary,
    path.join(root, "board-media"),
    mediaRuntime,
    logs,
    async (file, maxSize) => {
      const scale = `scale='min(${maxSize},iw)':'min(${maxSize},ih)':force_original_aspect_ratio=decrease:reset_sar=1`;
      const { stdout } = await runPreview(
        path.join(mediaRuntime, "bin/ffmpeg"),
        [
          "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
          "-threads", "1", "-i", file, "-map", "0:V:0",
          "-filter_threads", "1", "-vf", scale, "-frames:v", "1",
          "-pix_fmt", "rgba", "-c:v", "png", "-threads", "1", "-f", "image2pipe", "pipe:1",
        ],
        { encoding: "buffer", timeout: 15_000, maxBuffer: 16 * 1024 ** 2 },
      );
      if (!stdout.length) throw new Error("미리보기 이미지를 읽을 수 없어요.");
      return `data:image/png;base64,${stdout.toString("base64")}`;
    },
  );
  const editor: EditorBridge = fixture ? demo.editor : editorService;
  const cardNews = new CardNewsService({
    logs,
    root,
    store,
    runtime: app.isPackaged
      ? path.join(process.resourcesPath, "editor-runtime")
      : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"),
    chooseAsset: async (kind) => {
      const result = await dialog.showOpenDialog(window, {
        properties: ["openFile"],
        filters: [
          {
            name:
              kind === "image" ? "사진" : kind === "video" ? "영상" : "음악",
            extensions:
              kind === "image"
                ? ["jpg", "jpeg", "png", "webp"]
                : kind === "video"
                  ? ["mp4", "mov", "m4v"]
                  : ["mp3", "m4a", "wav", "aac"],
          },
        ],
      });
      return result.canceled ? null : result.filePaths[0];
    },
    chooseOutput: async (name) => {
      const result = await dialog.showSaveDialog(window, {
        defaultPath: name,
        filters: [{ name: "MP4 영상", extensions: ["mp4"] }],
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
    normalizeImage: (data) => {
      const image = nativeImage.createFromBuffer(data);
      if (image.isEmpty())
        throw new Error(
          "사진을 읽을 수 없어요. JPG·PNG·WebP 파일을 선택해주세요.",
        );
      const size = image.getSize();
      return (
        Math.max(size.width, size.height) > 1920
          ? image.resize(
              size.width > size.height ? { width: 1920 } : { height: 1920 },
            )
          : image
      ).toPNG();
    },
    validateFrame: (data) => {
      const image = nativeImage.createFromBuffer(data),
        size = image.getSize();
      if (image.isEmpty() || size.width !== 1080 || size.height !== 1920)
        throw new Error("카드 이미지는 1080×1920이어야 해요.");
    },
    reveal: (file) => shell.showItemInFolder(file),
    changed: (value) => emit("dashboard:changed", value),
  });
  protocol.handle("reels-media", (request) =>
    new URL(request.url).host === "content"
      ? boardMedia.media(request)
      : editorService.media(request),
  );
  const demoDocuments = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  let activeOperations = 0;
  const shutdown = new ShutdownSequence();
  let stopBlogSync: (() => void) | undefined;
  // The dashboard window may already be destroyed (only editor windows left, or
  // none at all), so dialogs fall back to no parent instead of a dead window.
  const messageBox = (options: Electron.MessageBoxSyncOptions) => {
    const parent = liveWindow(window);
    return parent
      ? dialog.showMessageBoxSync(parent, options)
      : dialog.showMessageBoxSync(options);
  };
  const workBusy = () =>
    activeOperations > 0 || shutdown.busy || editorService.busy || slowmo.busy || cardNews.busy || icloudDelivery.busy || downloads.busy || instagramInsights.busy || youtubeMetrics.busy;
  const confirmAbortJobs = () =>
    messageBox({
      type: "warning",
      buttons: ["취소", "종료"],
      defaultId: 0,
      cancelId: 0,
      message: "실행 중인 AI 작업이 있어요.",
      detail:
        "지금 종료하면 진행 중인 AI 작업이 중단되고, 다음 실행 때 중단됨으로 표시돼요.",
    }) === 1;
  // Set when the dashboard close guard already asked; consumed by the next before-quit.
  let jobAbortConfirmed = false;
  /**
   * "그래도 닫기" for the blog tab's embedded editors (and the dashboard page, probed with
   * them) holds for this one close or quit attempt only: every branch that cancels the
   * attempt calls cancelCloseAttempt(), and it expires on its own as a backstop.
   */
  let discardConfirmedAt = 0;
  const DISCARD_CONFIRM_TTL_MS = 5000;
  const discardConfirmed = () =>
    discardConfirmedAt > 0 && Date.now() - discardConfirmedAt < DISCARD_CONFIRM_TTL_MS;
  const cancelCloseAttempt = () => {
    discardConfirmedAt = 0;
  };
  let askingEditorDiscard = false;
  /** With embedded editors open, asks once (async) and calls `then` to retry the close or quit. */
  const editorsMayClose = (then: () => void) => {
    const host = liveWindow(window);
    if (
      discardConfirmed() ||
      !host ||
      !canonicalEditor.frames(host.webContents).length
    )
      return true;
    if (!askingEditorDiscard) {
      askingEditorDiscard = true;
      void canonicalEditor
        .confirmDiscard(host.webContents, host, undefined, true)
        .then(({ close }) => {
          if (!close) return;
          discardConfirmedAt = Date.now();
          then();
        })
        .finally(() => {
          askingEditorDiscard = false;
        });
    }
    return false;
  };
  app.on("before-quit", (event) => {
    if (shutdown.mayQuit()) return;
    // Every quit during cleanup (e.g. window-all-closed after the editors close) waits.
    event.preventDefault();
    if (shutdown.started) return;
    const confirmed = jobAbortConfirmed;
    jobAbortConfirmed = false;
    if (workBusy()) {
      cancelCloseAttempt();
      messageBox({
        type: "info",
        message: "진행 중인 작업이 끝난 뒤 종료해주세요.",
      });
      return;
    }
    if ((workflowHost.runningJobs() > 0 || schedulerRuns() > 0) && !confirmed && !confirmAbortJobs()) {
      cancelCloseAttempt();
      return;
    }
    if (
      !editorsMayClose(() => {
        // The job question (if any) was already answered in this quit.
        jobAbortConfirmed = true;
        app.quit();
      })
    )
      return;
    stopBlogSync?.();
    workflowNotifications.dispose();
    for (const toast of workflowToasts) toast.close();
    workflowToasts.clear();
    workbench?.dispose();
    blogResults.dispose();
    boardMedia.dispose();
    void shutdown.run(
      () =>
        Promise.all([
          downloads.dispose(),
          Promise.resolve(scheduler?.dispose()).catch(error => console.error("Scheduler close failed:", error)),
        ])
          .then(() => editorService.dispose())
          .then(() => canonicalEditor.dispose())
          .then(() =>
            workflowHost
              .dispose()
              .catch((error) => console.error("Workflow server close failed:", error)),
          )
          .then(() => closeAgent?.())
          .then(() => { editsNative.dispose(); return native.dispose(); }),
      () => app.quit(),
    );
  });
  // Only the dashboard window's main frame: the blog tab's embedded editors are subframes.
  const handle = (name: string, fn: (...args: any[]) => unknown) =>
    ipcMain.handle(`reels:${name}`, async (event, ...args) => {
      const dashboard = liveWindow(window);
      if (
        !trustedIpcSender({
          sender: event.sender,
          frame: event.senderFrame,
          dashboard: dashboard && {
            sender: dashboard.webContents,
            frame: dashboard.webContents.mainFrame,
          },
        })
      )
        throw new Error("Untrusted IPC sender");
      return fn(...args);
    });
  handle("apiCredits:list", () => creditGuard.credits());
  handle("apiCredits:record", (input: unknown) => creditGuard.recordObservation(apiCreditObservationInput.parse(input)));
  const meeting = new MeetingNotes(creditGuard);
  let runEpisodeTranscriptionForAgent:
    | import("../domain/transcription/transcription").TranscriptionPort["transcribeEpisode"]
    | undefined;
  let instagramPublisher: ((input: import("../domain/publishing/instagram-publish").InstagramPublishInput) => Promise<unknown>) | undefined;
  if (!fixture && process.platform === "darwin") {
    const muse = new MuseChat(backgroundQA ? path.join(root, "muse-qa") : undefined);
    handle("muse:paired", () => muse.paired());
    handle("muse:send", async (message: unknown, id: unknown) => {
      if (typeof id !== "string" || id.length !== 36) return { status: "invalid" };
      let reply = "";
      const status = await muse.send(message, text => {
        reply = text;
        emit("muse:reply", { id, text });
      });
      // A fast invoke can resolve before the last streaming event is dispatched.
      return { status, reply };
    });
    handle("muse:stop", () => muse.stop());
    app.on("before-quit", () => muse.stop());

    let transcribingEpisode = false;
    // QA only (`tests/electron/episode-api-transcript.spec.ts`): the file holds what OpenAI
    // would return, so the card flow runs without credits or network, and each call is
    // recorded in `<file>.calls` for the test to read.
    const apiFixture = process.env.REELS_EPISODE_API_FIXTURE;
    const transcribeSource = apiFixture
      ? async () => {
          await appendFile(apiFixture + ".calls", "called\n");
          return { provider: "openai" as const, text: (await readFile(apiFixture, "utf8")).trim() };
        }
      : (file: string, context: string) => meeting.transcribe(file, context, "episode-transcript");
    const executeEpisodeTranscription = async (options: {
      id: string;
      linkedSource?: string;
      sourcePath?: string;
      workDirectory?: string;
      interactive: boolean;
    }) => {
      agentSession.assertWritable();
      if (transcribingEpisode) throw new Error("다른 회차 원본을 전사 중이에요.");
      transcribingEpisode = true;
      activeOperations++;
      try {
        const project = (await store.load()).projects.find(p => p.id === options.id);
        if (!project || !isYoutubeEpisode(project)) throw new Error("유튜브 회차 카드를 선택해 주세요.");
        let source: string;
        if (options.linkedSource !== undefined) {
          const checked = await contentLibrary.resolveMedia(options.id, options.linkedSource);
          if (checked.role !== "footage" || !checked.info.isFile()) throw new Error("연결된 촬영 원본을 선택해 주세요.");
          source = checked.path;
        } else if (options.sourcePath !== undefined) {
          source = await realpath(options.sourcePath);
        } else if (options.interactive) {
          const picked = await dialog.showOpenDialog(window, { title: "회차에 연결하고 전사할 촬영 원본",
            properties: ["openFile"], filters: [{ name: "촬영 영상", extensions: ["mov", "mp4", "m4v"] }] });
          if (picked.canceled || !picked.filePaths[0]) return null;
          source = await realpath(picked.filePaths[0]);
        } else {
          const videos = (project.resources ?? []).filter(r => r.role === "footage" && isEpisodeVideo(r.path));
          if (videos.length === 0) throw new Error("이 회차 카드에 연결된 영상 원본이 없어요. sourcePath를 지정하거나 원본을 먼저 연결해 주세요.");
          if (videos.length > 1) throw new Error("이 회차 카드에 영상 원본이 여러 개예요. sourcePath를 지정해 주세요.");
          source = await realpath(videos[0].path);
        }
        if (!isEpisodeVideo(source)) throw new Error("MOV, MP4 또는 M4V 촬영 원본을 선택해 주세요.");
        let directory = options.workDirectory ? await realpath(options.workDirectory) : episodeWorkDir(source);
        if (!directory) {
          if (!options.interactive) {
            throw new Error("작업 폴더를 자동으로 찾을 수 없어요(EPxx/source 구조가 아님). workDirectory를 지정해 주세요.");
          }
          const picked = await dialog.showOpenDialog(window, { title: "이 회차의 전사 결과를 저장할 작업 폴더",
            defaultPath: path.dirname(source), properties: ["openDirectory", "createDirectory"] });
          if (picked.canceled || !picked.filePaths[0]) return null;
          directory = await realpath(picked.filePaths[0]);
        }
        const result = await transcribeEpisode(source, directory);
        // The shared OpenAI credit (feature episode-transcript). Whisper word times stay the timing source.
        const api = await attachApiTranscript({ source, cache: result.cache,
          work: result.directory === directory ? directory : undefined,
          hint: "후라이윤 유튜브 토크. " + project.title, transcribe: transcribeSource });
        const dashboard = await store.update(current => {
          const card = current.projects.find(p => p.id === options.id);
          if (!card) throw new Error("전사 중 회차 카드가 삭제됐어요. 결과는 작업 폴더에 저장했어요.");
          const resources = card.resources ??= [];
          const file = path.basename(source);
          const outputs = episodeFiles.map(name => ({ role: "document" as const,
            label: file + " · " + name, path: path.join(result.directory, name) }));
          if (api.status !== "skipped") outputs.push(...apiFiles.map(name => ({ role: "document" as const,
            label: file + " · " + name, path: path.join(api.directory, name) })));
          for (const item of [{ role: "footage" as const, label: file, path: source }, ...outputs]) {
            if (!resources.some(r => r.path === item.path && r.role === item.role)) resources.push(item);
          }
          return current;
        });
        emit("dashboard:changed", dashboard);
        return {
          projectId: options.id,
          sourcePath: source,
          directory: result.directory,
          reused: result.reused,
          files: episodeFiles.map(name => path.join(result.directory, name)),
          api: api.status === "skipped"
            ? api
            : { ...api, files: apiFiles.map(name => path.join(api.directory, name)) },
        };
      } finally { transcribingEpisode = false; activeOperations--; }
    };
    runEpisodeTranscriptionForAgent = async (input) => {
      const outcome = await shutdown.track(() => executeEpisodeTranscription({
        id: input.projectId,
        sourcePath: input.sourcePath,
        workDirectory: input.workDirectory,
        interactive: false,
      }));
      if (!outcome) throw new Error("회차 전사가 취소됐어요.");
      return outcome;
    };
    handle("episodeTranscription:run", async (id: string, linkedSource?: string) => {
      const outcome = await executeEpisodeTranscription({ id, linkedSource, interactive: true });
      if (!outcome) return null;
      return {
        directory: outcome.directory,
        reused: outcome.reused,
        api: outcome.api.status === "skipped"
          ? outcome.api
          : { status: outcome.api.status, directory: outcome.api.directory },
      };
    });
    const notesRoot = path.join(os.homedir(), "Library/Group Containers/group.com.apple.notes");
    const notesOutput = path.join(root, "call-shorts-notes");
    let runningNotes = false;
    handle("callShorts:previewNotes", async (prefix: unknown) =>
      (await recentNotesRecordings(notesRoot, callNotesPrefixSchema.parse(prefix)))
        .map(({ id, createdAt, available }) => ({ id, createdAt, available })));
    handle("callShorts:transcribeNotes", async (selection: unknown) => {
      if (runningNotes) throw new Error("다른 녹음을 전사 중이에요.");
      runningNotes = true;
      try { return await withImportedCallNotes(notesRoot, notesOutput, selection, transcribeLocalCallRecordings); }
      finally { runningNotes = false; }
    });
    handle("callShorts:revealNotesOutput", async () => {
      const expected = path.join(await realpath(root), "call-shorts-notes");
      const found = await realpath(notesOutput).catch(() => "");
      if (found !== expected || await shell.openPath(found))
        throw new Error("로컬 전사 폴더를 열 수 없어요.");
    });
    const session = new EditsShareSession(powerMonitor);
    const share = new EditsFinalShare(root, editsNative,
      async (id) => (await store.load()).projects.find((project) => project.id === id), session);
    instagramPublisher = input => shutdown.track(async () => {
      const result = await publishInstagram(input, share, edits,
        async id => (await store.load()).projects.find(project => project.id === id));
      if (!("url" in result) || !result.url || result.state !== "confirmed") return result;
      // A delayed insights snapshot never invalidates an Edits publication receipt.
      try {
        const insights = input.mode === "now" ? await refreshInstagramInsights() : await instagramInsights.get();
        const post = insights.snapshot?.media.find(item => instagramCode(item.permalink) === instagramCode(result.url!));
        return { ...result, permalink: post?.permalink ?? result.url, publishedAt: post?.publishedAt ?? null };
      } catch { return { ...result, permalink: result.url, publishedAt: null }; }
    });
    const textArgument = (value: unknown) => {
      if (typeof value !== "string" || !value || value.length > 256) throw new Error("Invalid Edits Share argument");
      return value;
    };
    handle("editsFinalShare:connectionStatus", () => shutdown.track(async (): Promise<import("../domain/publishing/edits-final-share").EditsConnectionStatus> => {
      try {
        const status = await editsNative.invoke("status", {});
        if (!status || [status.trusted, status.screenCaptureAllowed, status.installed, status.running]
          .some((value) => typeof value !== "boolean")) return { state: "unavailable" };
        return { state: "checked", accessibility: status.trusted, screenRecording: status.screenCaptureAllowed,
          installed: status.installed, running: status.running,
          screen: session.blocked || status.screenLocked === true ? "locked"
            : status.screenLocked === false ? "unlocked" : "unknown" };
      } catch {
        return { state: "unavailable" };
      }
    }));
    handle("editsFinalShare:openPermissionSettings", (pane: unknown) => {
      const anchor = pane === "accessibility" ? "Privacy_Accessibility"
        : pane === "screen-recording" ? "Privacy_ScreenCapture" : null;
      if (!anchor) throw new Error("Invalid Edits permission pane");
      if (session.blocked) throw new Error("Unlock the Mac before opening System Settings");
      return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`);
    });
    handle("editsFinalShare:preview", (id: unknown) =>
      shutdown.track(() => share.preview(textArgument(id))));
    handle("editsFinalShare:applyCaption", (id: unknown, token: unknown, caption: unknown) =>
      shutdown.track(() => share.applyCaption(textArgument(id), textArgument(token), caption)));
    handle("editsFinalShare:confirm", (id: unknown, token: unknown) =>
      shutdown.track(() => share.confirm(textArgument(id), textArgument(token))));
    handle("editsFinalShare:recheck", (id: unknown) =>
      shutdown.track(() => share.recheck(textArgument(id))));
    handle("editsFinalShare:cancel", (token: unknown) => share.cancel(textArgument(token)));
    app.once("will-quit", () => session.invalidate());
  }
  if (!fixture) {
    const shorts = callShortsSource(
      app.isPackaged ? path.join(os.homedir(), "side/reels-dashboard") : app.getAppPath(),
      root,
      path.join(app.isPackaged ? path.join(process.resourcesPath, "editor-runtime") : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"), "bin/ffprobe"),
      !backgroundQA && process.env.REELS_NOTES_AUTOMATION_DISABLED !== "1" && process.platform === "darwin",
    );
    app.once("will-quit", shorts.stop);
    handle("callShorts:status", shorts.status);
    handle("meetingNotes:transcribe", async (raw: unknown) => {
      const context = meetingContext.parse(raw);
      const host = liveWindow(window);
      if (!host) return null;
      const result = await dialog.showOpenDialog(host, {
        title: "OpenAI로 전사할 음성·영상",
        properties: ["openFile"],
        filters: [{ name: "음성·영상", extensions: ["wav", "m4a", "mp3", "mp4", "mov", "m4v", "webm", "ogg", "flac"] }],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      return meeting.transcribe(result.filePaths[0], context);
    });
    handle("meetingNotes:summarize", (input: unknown) => meeting.summarize(input));
  }
  handle("executionLogs:list", () => logs.list());
  handle("workflow:request", (action, input) => requestWorkflow(workflowAction.parse(action), input));
  handle("workflow:hostStatus", () => workflowHost.status());
  handle("blog:canonicalProjects", () => canonicalEditor.projects());
  handle("blog:canonicalIssues", () => canonicalEditor.issues());
  handle("blog:openCanonical", (projectId) =>
    canonicalEditor.open(String(projectId), liveWindow(window)?.webContents),
  );
  handle("blog:closeCanonical", (projectId) => {
    const host = liveWindow(window);
    if (!host) return { close: true, unsaved: false };
    return canonicalEditor
      .confirmDiscard(host.webContents, host, String(projectId))
      .then((result) => {
        // The renderer removes the iframe next; the server goes once no frame is left.
        if (result.close) canonicalEditor.release(String(projectId), host.webContents);
        return result;
      });
  });
  handle("blog:readDocument", (projectId, file) => blogs.readDocument(projectId, file));
  handle("blog:results", () => blogResults.list());
  handle("blog:readResult", (id) => blogResults.read(id));
  handle("blog:previewResult", (id) => blogResults.preview(id));
  handle("blog:addResult", async () => {
    const result = await dialog.showOpenDialog(window, {title:"블로그 분석 결과 폴더 연결", properties:["openDirectory"]});
    return result.canceled ? null : blogResults.register(result.filePaths[0]);
  });
  handle("blog:extract", (input) => extractBlog(input));
  handle("blog:removeResult", (id) => blogResults.remove(id));
  handle("blog:extractDirectory", () => blogExtractor.defaultParent());
  handle("blog:chooseExtractDirectory", async () => {
    const result = await dialog.showOpenDialog(window, { title: "블로그 추출 결과 저장 위치", properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? null : blogExtractor.setDefaultParent(result.filePaths[0]);
  });
  handle("blog:load", (projectId) => blogs.load(projectId));
  handle("blog:save", (draft) => blogs.save(draft));
  handle("analysis:mosaicSample", (projectId, sampleId) => analysis.mosaicSample(projectId, sampleId));
  handle("analysis:mosaicExport", async (input) => {
    const result = await dialog.showSaveDialog(window, { defaultPath: "mosaic.png", filters: [{ name: "PNG 이미지", extensions: ["png"] }] });
    if (result.canceled || !result.filePath) return null;
    return analysis.mosaicExport(input, result.filePath);
  });
  for (const method of ["providers", "start", "search", "correct"] as const) {
    handle(`analysis:${method}`, (...args: unknown[]) =>
      (analysis[method] as (...values: unknown[]) => unknown).apply(
        analysis,
        args,
      ),
    );
  }
  for (const method of [
    "list",
    "load",
    "save",
    "chooseAsset",
    "preview",
    "export",
    "job",
    "cancel",
    "reveal",
  ] as const) {
    handle(`cardNews:${method}`, (...args: unknown[]) =>
      (cardNews[method] as (...values: unknown[]) => unknown).apply(
        cardNews,
        args,
      ),
    );
  }
  if (workbench) {
    for (const method of [
      "state",
      "start",
      "snapshot",
      "write",
      "resize",
      "stop",
      "remove",
      "close",
      "setTerminalBackend",
      "reattach",
    ] as const) {
      handle(`workbench:${method}`, (...args: unknown[]) => {
        if (workbenchError)
          throw new Error(
            "개발 작업공간 설정을 읽지 못했어요. 소스 폴더를 다시 연결해주세요.",
          );
        return (workbench[method] as (...values: unknown[]) => unknown).apply(
          workbench,
          args,
        );
      });
    }
    handle("workbench:chooseWorkspace", async () => {
      const result = await dialog.showOpenDialog(window, {
        title: "Reels Dashboard 소스 폴더",
        properties: ["openDirectory"],
      });
      if (result.canceled) return workbench.state();
      const state = await workbench.chooseWorkspace(result.filePaths[0]);
      workbenchError = undefined;
      return state;
    });
    handle("workbench:openPreview", () => shell.openExternal(PREVIEW_URL));
    handle("workbench:hideWindow", () => window.hide());
  }
  for (const method of [
    "runtime",
    "chooseVideo",
    "chooseCoverSource",
    "setCoverSource",
    "fromPhotos",
    "list",
    "load",
    "save",
    "preview",
    "export",
    "job",
    "cancel",
    "reveal",
    "playbackCopy",
  ] as const) {
    handle(`editor:${method}`, (...args: unknown[]) =>
      (editor[method] as (...values: unknown[]) => unknown).apply(editor, args),
    );
  }
  const requestPhotos = async (method: unknown, args: unknown = {}) => {
    validateRequest(method, args);
    const input = { ...(args as Arguments) };
    const work = async () => {
      for (const key of ["file", "decision", "plan"])
        if (input[key]) await resolveGrantedFile(input[key], grants);
      if (input.to && !destinations.has(input.to))
        throw new Error("Choose a destination directory first");
      if (method === "export.plan" || method === "move.plan") {
        // 저장된 목록으로 만든 계획은 현재 자산과 대조를 통과해야 한다.
        const decision = await (input.decision
          ? readFile(input.decision, "utf8")
          : Promise.reject(new Error("no decision file")))
          .then((text) => JSON.parse(text) as Record<string, unknown>)
          .catch(() => undefined);
        if (
          decision &&
          typeof decision.indexRunID === "string" &&
          Array.isArray(decision.includedAssetIDs)
        ) {
          const check = await photosCatalog.check({
            indexRunId: decision.indexRunID,
            ...(typeof decision.groupID === "string"
              ? { groupId: decision.groupID }
              : {}),
            assetIds: decision.includedAssetIDs.filter(
              (id): id is string => typeof id === "string",
            ),
          });
          if (!check.allowed) throw new Error(check.message);
        }
      }
      if (method === "move.apply") {
        const result = await dialog.showMessageBox(window, {
          type: "warning",
          buttons: ["취소", "검증 후 원본 이동"],
          defaultId: 0,
          cancelId: 0,
          message: "Photos 원본을 최근 삭제된 항목으로 이동할까요?",
          detail:
            "대상 업로드와 해시 검증 후 선택한 원본을 삭제합니다. 복사만 원하면 취소하세요.",
        });
        if (result.response !== 1) throw new Error("이동을 취소했어요.");
      }
      if (method === "groups.inspect" && !photosDemo) {
        const base = path.join(root, "evidence");
        await mkdir(base, { recursive: true, mode: 0o700 });
        input.output = await realpath(await mkdtemp(path.join(base, "page-")));
      }
      const demoInput = { ...input };
      for (const key of ["file", "decision", "plan"])
        if (demoDocuments.has(demoInput[key]))
          demoInput[key] = demoDocuments.get(demoInput[key])!;
      const result = photosDemo
        ? await demo.request(method, demoInput)
        : await native.request(method, input);
      await recordPhotosCatalog(method, input, result);
      if (method === "groups.inspect" && !photosDemo) {
        const inspection = result as Inspection;
        for (const sample of inspection.sampleFiles) {
          const resolved = await realpath(sample);
          if (!resolved.startsWith(input.output + path.sep))
            throw new Error("Evidence escaped output directory");
          imageGrants.add(resolved);
        }
      }
      if (method.endsWith(".apply"))
        await store.document(method.replace(".", "-") + "-receipt", result);
      return result;
    };
    if (method === "status") return work();
    activeOperations++;
    const result = queue.then(work).finally(() => {
      activeOperations--;
    });
    queue = result.catch(() => {});
    return result;
  };
  handle("request", requestPhotos);
  const terminalSetting = async () =>
    resolveTerminalSetting(process.env, await terminalSettings.get(), developmentMode);
  handle("terminal-setting:get", terminalSetting);
  handle("terminal-setting:set", async (enabled: unknown) => {
    await terminalSettings.set(enabled);
    return terminalSetting();
  });
  handle("terminal-setting:relaunch", () => {
    if (workBusy() || workflowHost.runningJobs() > 0 || schedulerRuns() > 0)
      throw new Error("진행 중인 작업이 끝난 뒤 다시 시작해주세요.");
    app.relaunch();
    app.quit();
  });
  handle("photosSync:get", (input: unknown) => photosSync.view(input));
  handle("photosCatalog:overview", () => photosCatalog.overview());
  handle("photosCatalog:day", (value: unknown) => {
    const input = photosCatalogDayInput.parse(value);
    return photosCatalog.day(input.localDate, {
      includeAssets: input.includeAssets ?? false,
    });
  });
  handle("photosCatalog:select", (value: unknown) =>
    photosCatalog.select(photosCatalogSelectInput.parse(value)),
  );
  handle("photosCatalog:verify", (value: unknown) =>
    verifyPhotosCatalogDay(photosCatalogVerifyInput.parse(value).localDate),
  );
  handle("cover-preferences:get", () => coverPreferences.get());
  handle("planning:get", () => planning.get());
  handle("planning:update", (input: unknown) => planning.update(input));
  // Read-only: the same queue the CLI computes. Starting or changing anything stays in `reels autopilot`.
  const autopilot = new AutopilotStore(root);
  handle("autopilot:get", async () => {
    const [snapshot, dashboard, config, state] = await Promise.all([planning.get(), store.load(), autopilot.readConfig(), autopilot.readState()]);
    return computeAutopilotView({ planning: snapshot, projects: dashboard.projects, state, config, now: new Date(), probe: { isAlive: processAlive, startedAt: processStartTime } });
  });
  handle("youtube:get", (input: unknown) => youtube.get(input));
  handle("youtube:refresh", () => youtube.refresh());
  handle("youtube:watch", (watch: unknown) => youtube.setWatch(watch));
  handle("youtube:connect", async () => {
    if (fixture) return emptyYoutubeState();
    const selected = await dialog.showOpenDialog({
      title: "YouTube 조회용 인증 파일 선택 (authorized user JSON)",
      properties: ["openFile", "showHiddenFiles"],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    return youtubeMetrics.connect(selected.filePaths[0]);
  });
  handle("instagram:get", (input: unknown) => fixture ? demo.instagramInsights!.get() : instagramInsights.get(input ?? {}));
  handle("instagram:topics", (input: unknown) => fixture ? demo.instagramInsights!.setTopics(input as Record<string,string>) : instagramInsights.setTopics(input));
  handle("instagram:refresh", refreshInstagramInsights);
  handle("instagram:connect", async (value: unknown) => {
    const input = instagramConnectionInput.parse(value);
    if (fixture) return demo.instagramInsights!.connect(input);
    const selected = await dialog.showOpenDialog(window, {
      title: "Instagram 조회 토큰 파일 선택",
      properties: ["openFile", "showHiddenFiles"],
      defaultPath: path.join(os.homedir(), ".private", "meta-ig-token"),
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    activeOperations++;
    try { return await instagramInsights.connect(input, selected.filePaths[0]); }
    finally { activeOperations--; }
  });
  handle("cover-preferences:set", (input: unknown) => coverPreferences.set(input));
  handle("clip-upload:create", createClipBundle);
  handle("icloud:status", (value: unknown) => icloudDelivery.status(icloudStatusInput.parse(value).paths));
  handle("icloud:list", () => icloudDelivery.list());
  handle("icloud:configure", (input: unknown) => {
    agentSession.assertWritable();
    return icloudDelivery.configure(input);
  });
  handle("icloud:start", (input: unknown) => {
    agentSession.assertWritable();
    return icloudDelivery.start(input);
  });
  handle("icloud:get", (jobId: string) => icloudDelivery.get(jobId));
  handle("icloud:readiness", (input: unknown) => icloudDelivery.readiness(input));
  handle("agent:context", (context) => agentSession.update(context));
  handle("saveDocument", async (name: string, data: unknown) => {
    safeDocumentName(name);
    const file = await store.document(name, data);
    grants.add(file);
    if (fixture) {
      demoDocuments.set(
        file,
        await demo.saveDocument(path.basename(file), data),
      );
    }
    return file;
  });
  handle("openDocument", async () => {
    const result = await dialog.showOpenDialog(window, {
      properties: ["openFile"],
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled) return null;
    const file = await realpath(result.filePaths[0]);
    const content = await readFile(file, "utf8");
    if (content.length > 1024 * 1024) throw new Error("Document too large");
    const data = JSON.parse(content);
    grants.add(file);
    if (fixture)
      demoDocuments.set(
        file,
        await demo.saveDocument(path.basename(file), data),
      );
    return { path: file, data };
  });
  handle("chooseDestination", async () => {
    if (fixture) {
      const destination = await demo.chooseDestination();
      if (destination) destinations.add(destination);
      return destination;
    }
    const result = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
      defaultPath:
        process.env.PHOTOSINDEX_EXPORT_ROOT ??
        path.join(
          os.homedir(),
          "Library/Mobile Documents/com~apple~CloudDocs/Naver Clip",
        ),
    });
    if (result.canceled) return null;
    const destination = await realpath(result.filePaths[0]);
    destinations.add(destination);
    return destination;
  });
  handle("imageURL", async (file: string) => {
    if (fixture) {
      if (!file.startsWith("/demo/"))
        throw new Error("Image access was not granted");
      return demo.imageURL(file);
    }
    const resolved = await resolveGrantedFile(file, imageGrants);
    const image = await readFile(resolved);
    if (image.length > 20 * 1024 * 1024) throw new Error("Image too large");
    return `data:image/jpeg;base64,${image.toString("base64")}`;
  });
  handle("loadDashboard", () => store.load());
  handle("projects:listEdits", () => contentLibrary.listEdits());
  handle("projects:progress", () => {
    const unified = store.unified();
    return unified ? progressSnapshot(unified.runs()) : null;
  });
  handle("projects:merge", (input) => {
    agentSession.assertWritable();
    if (editorService.busy || cardNews.busy) throw new Error("편집·내보내기가 끝난 뒤 합쳐주세요.");
    return contentLibrary.merge(input);
  });
  handle("projects:linkEdit", (input) => {
    agentSession.assertWritable();
    if (editorService.busy || cardNews.busy) throw new Error("편집·내보내기가 끝난 뒤 연결해주세요.");
    return contentLibrary.linkEdit(input);
  });
  handle("mobileBriefing:status", () => readMobileBriefingStatus(root));
  handle("mobileBriefing:open", async () => {
    const status = await readMobileBriefingStatus(root);
    if (!status.siteUrl)
      throw new Error("브리핑 사이트 연결 정보를 확인해주세요.");
    await shell.openExternal(status.siteUrl);
  });
  handle("saveDashboard", async (value: unknown, revision: unknown) => {
    if (typeof revision !== "string")
      throw new Error("현재 현황을 다시 조회해주세요.");
    await store.save(value, revision);
    emit("dashboard:changed", await store.load());
  });
  handle("routeMap:load", (id: string) => fixture ? demo.routeMap!.load(id) : routeLibrary.load(id));
  handle("contentMedia:list", (id: string, folder?: string, offset?: number) =>
    fixture
      ? demo.contentMedia!.list(id, folder, offset)
      : contentLibrary.mediaPage(id, folder, offset),
  );
  handle("contentMedia:thumbnail", (id: string, file: string) =>
    fixture
      ? demo.contentMedia!.thumbnail(id, file)
      : boardMedia.thumbnail(id, file),
  );
  handle("contentMedia:text", async (id: string, file: string) => {
    if (fixture) return demo.contentMedia!.text(id, file);
    const doc = await contentLibrary.documentText(id, file);
    const blogStyles = await documentBlogStyles(file, doc.text);
    return blogStyles === undefined ? doc : { ...doc, blogStyles };
  });
  handle("contentMedia:open", (id: string, file: string, options?: unknown) => {
    // Only an explicit boolean asks for a playback copy; anything else streams the original.
    const copy =
      typeof options === "object" &&
      options !== null &&
      (options as { copy?: unknown }).copy === true;
    const animated = (options as { animated?: unknown } | undefined)?.animated === true;
    return fixture
      ? demo.contentMedia!.open(id, file, { copy })
      : boardMedia.open(id, file, { copy, animated });
  });
  handle("contentMedia:gif", async (id: string, file: string) => {
    if (fixture) throw new Error("UNSUPPORTED: 데모 화면에서는 GIF를 만들 수 없어요.");
    const checked = await contentLibrary.resolveMedia(id, file);
    if (!checked.info.isFile()) throw new Error("GIF_SOURCE: 영상 파일을 선택해주세요.");
    const parsed = path.parse(checked.path);
    const chosen = await dialog.showSaveDialog(window, {
      title: "무음 GIF 저장",
      defaultPath: path.join(parsed.dir, `${parsed.name}.gif`),
      filters: [{ name: "GIF 이미지", extensions: ["gif"] }],
    });
    if (chosen.canceled || !chosen.filePath) return null;
    const outputPath = /\.gif$/i.test(chosen.filePath) ? chosen.filePath : `${chosen.filePath}.gif`;
    // The save panel already confirmed replacing an existing file.
    return convertGif({ sourcePath: checked.path, outputPath, overwrite: true });
  });
  handle("contentMedia:slowmo", async (id: string, file: string, options: unknown) => {
    if (fixture) throw new Error("UNSUPPORTED: 데모 화면에서는 슬로우 영상을 만들 수 없어요.");
    const checked = await contentLibrary.resolveMedia(id, file);
    if (!checked.info.isFile()) throw new Error("SLOWMO_SOURCE: 영상 파일을 선택해주세요.");
    const settings = (options && typeof options === "object" ? options : {}) as { speed?: unknown; start?: unknown; end?: unknown };
    const finiteNumber = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
    const speed = finiteNumber(settings.speed) ?? SLOWMO_DEFAULT_SPEED;
    const parsed = path.parse(checked.path);
    const chosen = await dialog.showSaveDialog(window, {
      title: "슬로우 영상 저장",
      defaultPath: path.join(parsed.dir, `${parsed.name}-slow${Math.round(speed * 100)}.mov`),
      filters: [{ name: "동영상", extensions: ["mov", "mp4"] }],
    });
    if (chosen.canceled || !chosen.filePath) return null;
    const outputPath = /\.(mov|mp4)$/i.test(chosen.filePath) ? chosen.filePath : `${chosen.filePath}.mov`;
    // The save panel already confirmed replacing an existing file.
    const job = await slowmo.start({
      sourcePath: checked.path, outputPath, overwrite: true, speed,
      start: finiteNumber(settings.start), end: finiteNumber(settings.end),
    });
    return slowmo.wait(job.id);
  });
  handle("revealResource", async (id: unknown, resource: unknown) => {
    if (typeof id !== "string" || typeof resource !== "string")
      throw new Error("Invalid resource request");
    shell.showItemInFolder(await contentLibrary.resolveLinked(id, resource));
  });
  handle("exportSnapshot", async () => {
    const snapshot = toSnapshot(await store.load());
    const result = await dialog.showSaveDialog(window, {
      defaultPath: "snapshot.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (result.canceled || !result.filePath) return null;
    await writeFile(result.filePath, JSON.stringify(snapshot, null, 2) + "\n", {
      mode: 0o600,
    });
    return result.filePath;
  });
  handle("syncSnapshot", async (endpoint: unknown, token: unknown) =>
    syncSnapshot(await store.load(), endpoint, token),
  );
  const createWindow = () => {
    window = new BrowserWindow({
      show: !backgroundQA,
      focusable: !backgroundQA,
      ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 14, y: 17 } } : {}),
      width: 1600,
      height: 1000,
      minWidth: 760,
      minHeight: 600,
      backgroundColor: "#10131c",
      title: displayName,
      webPreferences: {
        ...(backgroundQA ? { backgroundThrottling: false } : {}),
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        additionalArguments: [
          ...(fixture ? ["--reels-demo"] : []),
          ...(developmentMode ? [DEVELOPMENT_MODE_ARGUMENT] : []),
          ...(app.isPackaged ? [] : [DEV_BUILD_ARGUMENT]),
        ],
      },
    });
    if (developmentMode) {
      forwardHostShortcuts(window.webContents, (action) =>
        emit("workbench:shortcut", action),
      );
    }
    window.webContents.setWindowOpenHandler(({ url, referrer }) => {
      // An embedded editor may open only its help page. The handler is not told which
      // frame asked: a clicked editor link has focus, a script call sends the editor as referrer.
      if (
        canonicalEditor.owns(window.webContents.focusedFrame?.url) ||
        canonicalEditor.owns(referrer.url)
      ) {
        if (url === CANONICAL_EDITOR_HELP_URL) void shell.openExternal(url);
        return { action: "deny" };
      }
      try {
        const parsed = new URL(url);
        if (
          ["https:", "http:"].includes(parsed.protocol) &&
          !parsed.username &&
          !parsed.password
        )
          void shell.openExternal(parsed.href);
      } catch {
        /* Reject invalid and local URLs. */
      }
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    // An embedded editor frame stays on its own server's origin.
    window.webContents.on("will-frame-navigate", (event) => {
      if (event.isMainFrame || !canonicalEditor.owns(event.frame?.url)) return;
      if (new URL(event.frame!.url).origin !== new URL(event.url).origin)
        event.preventDefault();
    });
    // A real beforeunload refusal (an editor, the 원고·배치 draft or the experience form)
    // that this attempt's probe did not already settle; quit cleanup already asked.
    window.webContents.on("will-prevent-unload", (event) => {
      if (
        shutdown.started ||
        discardConfirmed() ||
        canonicalEditor.confirmUnload(window)
      )
        event.preventDefault();
      else cancelCloseAttempt();
    });
    window.on("focus", () => workflowNotifications.clearUnread());
    window.webContents.session.setPermissionRequestHandler(
      (_webContents, _permission, callback) => callback(false),
    );
    // Embedded editors had a partition that refused every permission check too.
    window.webContents.session.setPermissionCheckHandler(
      (_webContents, _permission, requestingOrigin) =>
        !canonicalEditor.owns(requestingOrigin),
    );
    window.on("close", (event) => {
      if (shutdown.started) return;
      if (workBusy()) {
        event.preventDefault();
        cancelCloseAttempt();
        messageBox({
          type: "info",
          message: "진행 중인 작업이 끝난 뒤 닫아주세요.",
        });
        return;
      }
      // Closing the dashboard quits the app, which aborts embedded SDK jobs: ask here,
      // while the window still exists, and quit only on 종료.
      const host = window;
      if (!editorsMayClose(() => host.close())) {
        event.preventDefault();
        return;
      }
      if (workflowHost.runningJobs() > 0 || schedulerRuns() > 0) {
        event.preventDefault();
        if (confirmAbortJobs()) {
          jobAbortConfirmed = true;
          app.quit();
        } else cancelCloseAttempt();
      }
    });
    void window.loadFile(path.join(app.getAppPath(), "dist/index.html"));
  };
  createWindow();
  const showWindow = () => {
    if (backgroundQA) return;
    if (window.isDestroyed()) createWindow();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  if (!backgroundQA) installApplicationIdentity(showWindow, displayName, !app.isPackaged);
  if (app.isPackaged && !backgroundQA)
    void installCli({
      executable: process.execPath,
      bundle: path.join(process.resourcesPath, "cli/reels.mjs"),
      binDir: path.join(os.homedir(), ".local/bin"),
    }).then(
      (result) => console.info("[cli-install]", result.status, result.target, "reason" in result ? result.reason : ""),
      (error: unknown) => console.warn("[cli-install] failed", error instanceof Error ? error.message : error),
    );
  workflowNotifications.start();
  if (!fixture && !backgroundQA) {
    let timer: NodeJS.Timeout | undefined;
    let checking = false;
    let catchUp = true;
    const webhook = blogPublishWebhook(store);
    const tick = blogBookingChecker(
      store,
      input => shutdown.track(() => {
        agentSession.assertWritable();
        return contentLibrary.setPublication(input);
      }),
      { published: webhook.enqueue },
    );
    const checkBookings = async () => {
      if (checking || shutdown.started) return;
      checking = true;
      clearTimeout(timer);
      const everything = catchUp;
      catchUp = false;
      let wakeAt = Infinity;
      try {
        wakeAt = await tick(Date.now(), everything);
      } catch (error) {
        console.warn("[blog-publications]", error instanceof Error ? error.message : error);
      }
      try {
        await webhook.flush(Date.now(), everything);
      } catch (error) {
        console.warn("[blog-webhook]", error instanceof Error ? error.message : error);
      } finally {
        checking = false;
        // At most a minute apart, so cards changed by any session are picked up.
        if (!shutdown.started)
          timer = setTimeout(checkBookings, Math.min(60_000, Math.max(1_000, wakeAt - Date.now())));
      }
    };
    const resumeBookings = () => {
      catchUp = true;
      void checkBookings();
    };
    powerMonitor.on("resume", resumeBookings);
    stopBlogSync = () => {
      clearTimeout(timer);
      powerMonitor.off("resume", resumeBookings);
    };
    void checkBookings();
  }
  // Catch-up after the app was closed or the Mac slept: tick at start, on resume/unlock and every minute.
  scheduler?.start();
  powerMonitor.on("resume", () => void scheduler?.wake());
  powerMonitor.on("unlock-screen", () => void scheduler?.wake());
  app.on("second-instance", showWindow);
  if (!fixture) {
    const agent = await connectAgent(root, {
      publishInstagram: instagramPublisher,
      edits: { request: (name, input) => shutdown.track(() => edits.request(name, input)) },
      coverPreferences,
      planning,
      youtubeMetrics: youtube,
      latestInstagramSnapshot: () => instagramInsights.latestSnapshot(),
      instagramInsights: { get: input => instagramInsights.get(input), refresh: refreshInstagramInsights, setTopics: input => instagramInsights.setTopics(input) },
      clipUpload: { create: createClipBundle },
      gif: { convert: convertGif },
      slowmo,
      icloud: icloudDelivery,
      downloads,
      editor: editorService,
      session: agentSession,
      dashboard: () => store.load(),
      runRecords: async () => store.unified()?.runs(),
      content: contentLibrary,
      inputForms,
      forms: { request: requestWorkflow },
      analysis,
      analysisSelection: new AnalysisSelection(store, analysis, path.join(app.isPackaged ? path.join(process.resourcesPath, "editor-runtime") : path.join(app.getAppPath(), "native/editor-engine/.build/runtime"), "bin/ffmpeg")),
      blog: {
        publish: (input) => shutdown.track(() => canonicalEditor.publishSaved(input)),
        extract: extractBlog,
        results: () => blogResults.list(),
        link: (directory) => blogResults.register(directory),
        unlink: (id) => blogResults.remove(id),
      },
      blogComments,
      scheduler: scheduler && {
        get: (input) => scheduler!.getSchedules(input),
        set: (input) => scheduler!.setSchedule(input),
        runNow: (input) => scheduler!.runNow(input),
        runs: (input) => scheduler!.runs(input),
      },
      transcription: {
        credits: () => creditGuard.credits(),
        transcribeAudio: (input) => shutdown.track(async () => {
          if (input.outputPath) {
            const exists = await lstat(input.outputPath).then(() => true, () => false);
            if (exists) throw new Error("outputPath에 이미 파일이 있어요. 기존 파일은 덮어쓰지 않아요.");
          }
          const result = await meeting.transcribe(
            input.filePath,
            input.context ?? "",
            input.feature ?? "meeting-notes",
          );
          // An empty transcript is returned as-is: no file is created for footage without speech.
          if (!input.outputPath || result.empty) return result;
          const handle = await openFile(
            input.outputPath,
            fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
            0o600,
          );
          try {
            await handle.writeFile(result.text + "\n", "utf8");
            await handle.sync();
          } finally {
            await handle.close();
          }
          return { ...result, outputPath: input.outputPath };
        }),
        transcribeEpisode: async (input) => {
          if (!runEpisodeTranscriptionForAgent) {
            throw new Error("유튜브 회차 전사는 macOS 데스크톱 앱에서만 지원해요.");
          }
          return runEpisodeTranscriptionForAgent(input);
        },
      },
      preview: async (project, time, kind) => {
        const artifact = await editorService.previewArtifact(
          project,
          time,
          kind,
        );
        let image = nativeImage.createFromDataURL(artifact.image);
        if (image.isEmpty()) throw new Error("미리보기 PNG를 읽지 못했어요.");
        const size = image.getSize();
        if (Math.max(size.width, size.height) > 1280)
          image = image.resize(
            size.width >= size.height ? { width: 1280 } : { height: 1280 },
          );
        return {
          image: image.toDataURL(),
          manifest: artifact.manifest,
          displaySize: image.getSize(),
        };
      },
      open: (project) => emit("agent:project-opened", project),
      photos: requestPhotos,
      photosSync: { get: (input) => photosSync.view(input) },
      photosCatalog: {
        overview: () => photosCatalog.overview(),
        day: (input) => photosCatalog.day(input.localDate, { includeAssets: input.includeAssets ?? false }),
        select: (input) => photosCatalog.select(input),
        verify: (input) => verifyPhotosCatalogDay(input.localDate),
      },
    }, requestWorkflow);
    closeAgent = agent.close;
    if ("error" in agent.mcp)
      console.warn(`MCP HTTP endpoint unavailable: ${agent.mcp.error}`);
    else console.info(`MCP endpoints: ${agent.mcp.url} ${agent.mcp.workflowUrl}`);
  }
  app.on("activate", () => {
    showWindow();
  });
}
app.on("window-all-closed", () => app.quit());
