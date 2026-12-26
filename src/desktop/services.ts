import { EditsAutomation } from "../engine/edits";
import { EditsNativeClient } from "../engine/native/edits-native";
import { watch as watchFiles } from "node:fs";
import { CoverPreferencesStore } from "../backend/publishing/cover-preferences";
import { PlanningStore } from "../backend/planning/planning-store";
import { AutopilotStore } from "../backend/autopilot/autopilot-store";
import { InstagramInsightsStore } from "../backend/insights/instagram-insights-store";
import { YoutubeMetricsStore } from "../backend/insights/youtube-metrics-store";
import { emptyYoutubeState } from "../domain/insights/youtube-metrics";
import { sha256Hex } from "../shared/node/hash";
import { ExecutionLogs } from "../shared/node/execution-logs";
import { BlogResults } from "../backend/blog/blog-results";
import { demoMaterializer } from "../engine/native/demo-photos-materializer";
import { BlogComments } from "../backend/blog/blog-comments";
import { workflowRequest } from "../backend/workflow/client";
import type { WorkflowAction } from "../domain/workflow/workflow";
import { DesktopWorkflowHost } from "./lifecycle/workflow-host";
import { MediaAnalysis } from "../backend/analysis/media-analysis";
import { BlogLibrary } from "../backend/blog/blog-library";
import { runnersByKind, Scheduler, schedulerEnabled } from "../backend/scheduler/scheduler";
import { PhotosSync, PhotosSyncRunner } from "../backend/photos/photos-sync";
import { AsideRunner, asideEnv, resolveAsideBin } from "../backend/scheduler/scheduler-aside";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";
import os from "node:os";
import { ApiCreditGuard } from "../backend/credit/api-credit";
import { createSuggestApi } from "../backend/blog/suggest-api";
import { MeetingNotes } from "../backend/transcription/meeting-notes";
import { EpisodeCardTranscription, episodeWording } from "../backend/transcription/episode-card-transcription";
import { Workbench } from "../backend/workbench/workbench";
import { TerminalSettingStore } from "../backend/workbench/terminal-setting";
import { developmentModeEnabled } from "../domain/workbench/development-mode";
import { AgentSession } from "../domain/editing/agent-session";
import { ContentLibrary, BoardMedia, VideoCopies } from "../backend/content";
import { ClipUpload } from "../backend/publishing/clip-upload";
import { ICloudDelivery } from "../backend/publishing/icloud-delivery";
import { ICloudDownload } from "../backend/publishing/icloud-download";
import { GifConverter } from "../engine/gif";
import { SlowmoService } from "../engine/slowmo";
import type { DriveStatus, DriveVolume } from "../domain/publishing/icloud-download";
import type { ICloudUploadStatus } from "../domain/publishing/icloud-delivery";
import { EditorService, type BundleAsset, type MaterializedMedia, type PhotosDayScan } from "../backend/editing/reels";
import { RouteLibrary } from "../backend/photos/route-library";
import { CardNewsService } from "../backend/editing/card-news";
import type { EditorBridge } from "../domain/editing/editor";
import { NativeClient } from "../engine/native/photosindex";
import { PhotosCatalogStore } from "../backend/photos/photos-catalog";
import { PhotosCatalogRecorder } from "../backend/photos/photos-catalog-recorder";
import { PhotosRequests } from "../backend/photos/photos-requests";
import { LocalStore } from "../backend/storage/local-store";
import type { Arguments, CommandMethod, GroupDetail, Status } from "../domain/photos/native-protocol";
import { events, type EventName } from "../middleware/ipc/channels";
import { createDemoBridge } from "../middleware/ipc/demo/demo";
import { ActiveOperations } from "./lifecycle/shutdown";
import type { RuntimePaths } from "./runtime-paths";
import type { MessageBoxOptions, nativeImage, OpenDialogOptions, SaveDialogOptions } from "electron";

/** What the services need from Electron. main.ts passes it, so this file creates no window and no dialog. */
export interface ServiceHost {
  paths: RuntimePaths;
  /** The demo run: no real credential, channel or library is read. */
  fixture: boolean;
  /** Photos calls use the demo library. */
  photosDemo: boolean;
  backgroundQA: boolean;
  /** Sends an event to the dashboard window, if there is one. */
  emit(name: EventName, value: unknown): void;
  openForm(formId: string): Promise<unknown>;
  /** The chosen path, or null when the dialog was cancelled. */
  chooseFile(options: OpenDialogOptions): Promise<string | null>;
  chooseSaveFile(options: SaveDialogOptions): Promise<string | null>;
  /** The index of the button that was pressed. */
  askMessage(options: MessageBoxOptions): Promise<number>;
  reveal(file: string): void;
  notify(notice: { title: string; body: string }): void;
  images: Pick<typeof nativeImage, "createFromBuffer">;
}

/**
 * Opens the store at `root`, starts the workflow server and creates every service that the IPC channels
 * and the agent tools share. It starts no schedule and registers no channel; main.ts does that and
 * disposes the services when the app quits.
 */
export async function createServices(root: string, host: ServiceHost) {
  const { paths, fixture, photosDemo, backgroundQA, emit } = host;
  const activity = new ActiveOperations();
  const logs = new ExecutionLogs(root);
  const store = new LocalStore(root);
  await store.initialize();
  const terminalSettings = new TerminalSettingStore(root);
  // The settings toggle (or REELS_DEV_MODE=1) turns the terminal workspace on for this run.
  const developmentMode =
    developmentModeEnabled(process.env) || (await terminalSettings.get());
  const binaryFingerprint = await readFile(path.join(paths.photosIndexApp, "Contents/MacOS/PhotosIndex"))
    .then((b) => sha256Hex(b))
    .catch(() => "missing");
  const socket = path.join(
    os.tmpdir(),
    `reels-${process.getuid?.() ?? 0}-${sha256Hex(root + "|" + paths.photosIndex + "|" + binaryFingerprint)
      .slice(0, 12)}.sock`,
  );
  const native = new NativeClient({
    cli: path.join(paths.photosIndex, "photosindex"),
    app: paths.photosIndexApp,
    socket,
    support: path.join(root, "native"),
    exportRoot: paths.exportRoot,
  });
  const editsNative = new EditsNativeClient(paths.editsHelper);
  const edits = new EditsAutomation(editsNative);
  const demo = createDemoBridge();
  const agentSession = new AgentSession();
  // One API credit for every paid feature (apiCreditFeatures), so reservations stay serialized.
  const creditGuard = new ApiCreditGuard(root);
  // Embedded workflow server: started before anything reads REELS_WORKFLOW_URL.
  const workflowHost = new DesktopWorkflowHost({
    webRoot: paths.web,
    profile: root,
    openForm: host.openForm,
    suggestApi: createSuggestApi(creditGuard),
  });
  const workflowStatus = await workflowHost.start();
  if (workflowStatus.message)
    console.warn(`Workflow server (${workflowStatus.state}): ${workflowStatus.message}`);
  const requestWorkflow = (action: WorkflowAction, input?: unknown) =>
    workflowHost.request(() => workflowRequest(action, input));
  const workbench = developmentMode
    ? new Workbench(root, (event) => emit(events.workbenchEvent, event))
    : undefined;
  let workbenchError: unknown;
  if (workbench) {
    try {
      await workbench.initialize(paths.sourceFolder);
    } catch (error) {
      workbenchError = error;
    }
  }
  const contentLibrary = new ContentLibrary(store, (value) =>
    emit(events.dashboardChanged, value),
    async () => [
      ...(await editorService.list()).map(p => ({ kind: "video" as const, id: p.id, title: p.name })),
      ...(await cardNews.list()).map(p => ({ kind: "card-news" as const, id: p.id, title: p.title })),
    ],
    path.resolve(paths.exportFolder),
  );
  const routeLibrary = new RouteLibrary(contentLibrary);
  const blogs = new BlogLibrary(store, contentLibrary);
  const blogResults = new BlogResults(store, () => emit(events.blogResultsChanged, null));
  const blogComments = new BlogComments(store);
  // Built-in schedules (docs/scheduler.md). A failure to open its database never stops the app.
  let scheduler: Scheduler | undefined;
  if (schedulerEnabled(process.env)) {
    try {
      const { home } = paths;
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
        notify: host.notify,
      });
    } catch (error) {
      console.warn("[scheduler] unavailable:", error instanceof Error ? error.message : error);
    }
  }
  const analysis = new MediaAnalysis(store, contentLibrary, paths.editorRuntime, logs);
  const coverPreferences = new CoverPreferencesStore(root);
  const planning = new PlanningStore(root);
  const instagramInsights = new InstagramInsightsStore(root, undefined, () => emit(events.instagramChanged, null));
  watchFiles(root, { persistent: false }, (_event, file) => {
    if (String(file) === "instagram-history.json") instagramInsights.clearError();
    if (["instagram-history.json", "instagram-connection.json", "instagram-collection.lock"].includes(String(file)))
      emit(events.instagramChanged, null);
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
    const image = host.images.createFromBuffer(Buffer.from(bytes));
    if (image.isEmpty()) throw new Error("UPLOAD_COVER_INVALID: 표지 이미지를 읽지 못했어요.");
    return image.toJPEG(95);
  });
  const gifConverter = new GifConverter(paths.editorRuntime, logs);
  const convertGif = (input: unknown) => activity.run(() => gifConverter.convert(input));
  const slowmo = new SlowmoService(paths.slowmo, logs);
  const videoCopies = new VideoCopies({
    content: contentLibrary,
    convertGif,
    slowmo,
    chooseGif: (defaultPath) => host.chooseSaveFile({
      title: "무음 GIF 저장",
      defaultPath,
      filters: [{ name: "GIF 이미지", extensions: ["gif"] }],
    }),
    chooseSlowmo: (defaultPath) => host.chooseSaveFile({
      title: "슬로우 영상 저장",
      defaultPath,
      filters: [{ name: "동영상", extensions: ["mov", "mp4"] }],
    }),
  });
  const createClipBundle = async (input: unknown) => {
    agentSession.assertWritable();
    return activity.run(() => clipUpload.create(input));
  };
  const downloads = new ICloudDownload({
    home: paths.home, userData: root, root: paths.icloudDrive,
    provider: {
      inspect: file => native.request("icloud.download.inspect", { path: file }, 15_000) as Promise<DriveStatus>,
      request: (file, identity) => native.request("icloud.download.request", { path: file, ...identity }, 15_000) as Promise<DriveStatus>,
      volume: file => native.request("icloud.volume.inspect", { path: file }, 15_000) as Promise<DriveVolume>,
    },
  });
  const icloudDelivery = new ICloudDelivery(
    contentLibrary,
    path.resolve(paths.exportFolder),
    files => native.request("icloud.status", { paths: JSON.stringify(files) }) as Promise<ICloudUploadStatus>,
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
  const photosCatalogRecorder = new PhotosCatalogRecorder(photosCatalog, photosCall, photosPermission);
  const photosRequests = new PhotosRequests({
    root,
    store,
    catalog: photosCatalog,
    recorder: photosCatalogRecorder,
    call: photosCall,
    demo: photosDemo,
    demoDocument: fixture ? (name, data) => demo.saveDocument(name, data) : undefined,
    confirmMove: async () =>
      (await host.askMessage({
        type: "warning",
        buttons: ["취소", "검증 후 원본 이동"],
        defaultId: 0,
        cancelId: 0,
        message: "Photos 원본을 최근 삭제된 항목으로 이동할까요?",
        detail:
          "대상 업로드와 해시 검증 후 선택한 원본을 삭제합니다. 복사만 원하면 취소하세요.",
      })) === 1,
    track: (operation) => activity.run(operation),
  });
  const demoMedia = demoMaterializer({
    supportRoot: path.join(root, "native"),
    ffmpeg: paths.ffmpeg,
    assets: async () =>
      ((await demo.request("groups.show", {})) as { assets: BundleAsset[] }).assets,
  });
  const editorService = new EditorService({
    logs,
    dashboardChanged: (value) => emit(events.dashboardChanged, value),
    root,
    store,
    runtime: paths.editorRuntime,
    chooseVideo: () => host.chooseFile({
      properties: ["openFile"],
      filters: [{ name: "영상", extensions: ["mov", "mp4", "m4v"] }],
    }),
    chooseCoverSource: () => host.chooseFile({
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
    }),
    chooseOutput: (name) => host.chooseSaveFile({
      defaultPath: name,
      filters: name.endsWith(".png")
        ? [{ name: "카드 이미지", extensions: ["png"] }]
        : [{ name: "영상", extensions: ["mov", "mp4"] }],
    }),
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
    reveal: host.reveal,
    changed: (project) => emit(events.projectChanged, project),
    catalogEdits: (links) => {
      void photosCatalog.linkEdits(links).catch((error) =>
        console.warn(
          "[photos-catalog] 편집 연결 기록",
          error instanceof Error ? error.message : error,
        ),
      );
    },
    renderStarted: (job) => emit(events.renderStarted, job),
  });
  // Daily Photos sync (docs/photos-sync.md): one day at a time, apart from the current date index.
  const photosSync = new PhotosSync({
    root,
    editor: editorService,
    excluded: () => photosCatalog.excludedAssetIds(),
    dashboard: () => store.load(),
    changed: () => emit(events.photosSyncChanged, null),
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
  const boardMedia = new BoardMedia(
    contentLibrary,
    path.join(root, "board-media"),
    paths.editorRuntime,
    logs,
    async (file, maxSize) => {
      const scale = `scale='min(${maxSize},iw)':'min(${maxSize},ih)':force_original_aspect_ratio=decrease:reset_sar=1`;
      const { stdout } = await runPreview(
        paths.ffmpeg,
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
    runtime: paths.editorRuntime,
    chooseAsset: (kind) => host.chooseFile({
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
    }),
    chooseOutput: (name) => host.chooseSaveFile({
      defaultPath: name,
      filters: [{ name: "MP4 영상", extensions: ["mp4"] }],
    }),
    normalizeImage: (data) => {
      const image = host.images.createFromBuffer(data);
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
      const image = host.images.createFromBuffer(data),
        size = image.getSize();
      if (image.isEmpty() || size.width !== 1080 || size.height !== 1920)
        throw new Error("카드 이미지는 1080×1920이어야 해요.");
    },
    reveal: host.reveal,
    changed: (value) => emit(events.dashboardChanged, value),
  });
  const meeting = new MeetingNotes(creditGuard);
  // The local Whisper runtime exists on macOS only.
  const episodeTranscription = process.platform === "darwin"
    ? new EpisodeCardTranscription({
        store,
        content: contentLibrary,
        session: agentSession,
        transcribe: episodeWording(meeting),
        chooseSource: () => host.chooseFile({
          title: "회차에 연결하고 전사할 촬영 원본",
          properties: ["openFile"],
          filters: [{ name: "촬영 영상", extensions: ["mov", "mp4", "m4v"] }],
        }),
        chooseWorkDirectory: (defaultPath) => host.chooseFile({
          title: "이 회차의 전사 결과를 저장할 작업 폴더",
          defaultPath,
          properties: ["openDirectory", "createDirectory"],
        }),
        changed: (dashboard) => emit(events.dashboardChanged, dashboard),
        track: (operation) => activity.run(operation),
      })
    : undefined;
  const autopilot = new AutopilotStore(root);
  return {
    activity, logs, store, terminalSettings, developmentMode, native, editsNative, edits, demo, agentSession,
    creditGuard, workflowHost, requestWorkflow, workbench, workbenchError, contentLibrary, routeLibrary, blogs,
    blogResults, blogComments, scheduler, analysis, coverPreferences, planning, instagramInsights,
    youtubeMetrics, youtube, refreshInstagramInsights, convertGif, slowmo, videoCopies, createClipBundle,
    downloads, icloudDelivery, photosCatalog, photosCatalogRecorder, photosRequests, editorService, photosSync,
    boardMedia, editor, cardNews, meeting, episodeTranscription, autopilot,
  };
}

export type Services = Awaited<ReturnType<typeof createServices>>;
