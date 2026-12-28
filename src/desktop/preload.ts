import { contextBridge, ipcRenderer } from "electron";
import type { DashboardBridge } from "../middleware/ipc/contract";
import { channels, events, ipcName, type Channel, type EventName } from "../middleware/ipc/channels";
import { createWorkbenchBridge } from "../middleware/ipc/workbench-bridge";
import { DEVELOPMENT_MODE_ARGUMENT } from "../domain/workbench/development-mode";
import { DEV_BUILD_ARGUMENT } from "./build-identity";
const invoke = (channel: Channel, ...args: unknown[]) =>
  ipcRenderer.invoke(ipcName(channel), ...args);
const subscribe = (name: EventName, callback: (value: any) => void) => {
  const listener = (_event: Electron.IpcRendererEvent, value: unknown) =>
    callback(value);
  ipcRenderer.on(name, listener);
  return () => {
    ipcRenderer.removeListener(name, listener);
  };
};
const workbench = createWorkbenchBridge(ipcRenderer);
const pipeline = { status: () => invoke(channels.callShorts.status) };
const callShorts: NonNullable<DashboardBridge["callShorts"]> = process.platform === "darwin"
  ? {
      ...pipeline,
      preview: (prefix: string) => invoke(channels.callShorts.previewNotes, prefix),
      transcribe: (input: { prefix: string; ids: string[] }) => invoke(channels.callShorts.transcribeNotes, input),
      reveal: () => invoke(channels.callShorts.revealNotesOutput),
    }
  : pipeline;
const bridge: DashboardBridge = {
  operations: { read: () => invoke(channels.operations.read) },
  monitoring: { read: (input) => invoke(channels.monitoring.read, input) },
  ...(!process.argv.includes("--reels-demo") ? {
    ...(process.platform === "darwin" ? { muse: {
      paired: () => invoke(channels.muse.paired),
      send: async (message: string, onReply: (text: string) => void) => {
        const id = crypto.randomUUID();
        const unsubscribe = subscribe(events.museReply, update => {
          if (update.id === id) onReply(update.text);
        });
        try {
          const result = await invoke(channels.muse.send, message, id);
          if (result.reply) onReply(result.reply);
          return result.status;
        } finally {
          unsubscribe();
        }
      },
      stop: () => invoke(channels.muse.stop),
    } } : {}),
    ...(process.platform === "darwin" ? { editsFinalShare: {
      connectionStatus: () => invoke(channels.editsFinalShare.connectionStatus),
      openPermissionSettings: (pane: "accessibility" | "screen-recording") =>
        invoke(channels.editsFinalShare.openPermissionSettings, pane),
      preview: (id: string) => invoke(channels.editsFinalShare.preview, id),
      applyCaption: (id: string, token: string, caption: string) => invoke(channels.editsFinalShare.applyCaption, id, token, caption),
      confirm: (id: string, token: string) => invoke(channels.editsFinalShare.confirm, id, token),
      recheck: (id: string) => invoke(channels.editsFinalShare.recheck, id),
      cancel: (token: string) => invoke(channels.editsFinalShare.cancel, token),
    } } : {}),
    ...(process.platform === "darwin" ? { episodeTranscription: {
      run: (id: string, source?: string) => invoke(channels.episodeTranscription.run, id, source),
    } } : {}),
    callShorts,
    apiCredits: {
      list: () => invoke(channels.apiCredits.list),
      record: (input: Parameters<NonNullable<DashboardBridge["apiCredits"]>["record"]>[0]) => invoke(channels.apiCredits.record, input),
      keys: () => invoke(channels.apiCredits.keys),
      saveKey: (input: Parameters<NonNullable<DashboardBridge["apiCredits"]>["saveKey"]>[0]) => invoke(channels.apiCredits.saveKey, input),
      removeKey: (provider: Parameters<NonNullable<DashboardBridge["apiCredits"]>["removeKey"]>[0]) => invoke(channels.apiCredits.removeKey, provider),
    },
    meetingNotes: {
      transcribe: (context: string) => invoke(channels.meetingNotes.transcribe, context),
      summarize: (input: Parameters<NonNullable<DashboardBridge["meetingNotes"]>["summarize"]>[0]) =>
        invoke(channels.meetingNotes.summarize, input),
    },
  } : {}),
  youtubeMetrics: {
    get: input => invoke(channels.youtube.get, input),
    connect: () => invoke(channels.youtube.connect),
    refresh: () => invoke(channels.youtube.refresh),
    setWatch: watch => invoke(channels.youtube.watch, watch),
  },
  instagramInsights: {
    get: input => invoke(channels.instagram.get, input),
    connect: input => invoke(channels.instagram.connect, input),
    refresh: () => invoke(channels.instagram.refresh),
    setTopics: input => invoke(channels.instagram.topics, input),
    onChanged: callback => subscribe(events.instagramChanged, callback),
  },
  planning: { get: () => invoke(channels.planning.get), update: input => invoke(channels.planning.update, input) },
  autopilot: { get: () => invoke(channels.autopilot.get) },
  executionLogs: { list: () => invoke(channels.executionLogs.list) },
  workflow: {
    request: (action, input) => invoke(channels.workflow.request, action, input),
    hostStatus: () => invoke(channels.workflow.hostStatus),
  },
  blog: { canonicalProjects: () => invoke(channels.blog.canonicalProjects), canonicalIssues: () => invoke(channels.blog.canonicalIssues), openCanonical: id => invoke(channels.blog.openCanonical, id), closeCanonical: id => invoke(channels.blog.closeCanonical, id), extract: input => invoke(channels.blog.extract, input), extractDirectory: () => invoke(channels.blog.extractDirectory), chooseExtractDirectory: () => invoke(channels.blog.chooseExtractDirectory), onExtractProgress: callback => subscribe(events.blogExtractProgress, callback), onResultsChanged: callback => subscribe(events.blogResultsChanged, callback), removeResult: id => invoke(channels.blog.removeResult, id), results: () => invoke(channels.blog.results), addResult: () => invoke(channels.blog.addResult), readResult: id => invoke(channels.blog.readResult, id), previewResult: id => invoke(channels.blog.previewResult, id), readDocument: (id, file) => invoke(channels.blog.readDocument, id, file), load: id => invoke(channels.blog.load, id), save: draft => invoke(channels.blog.save, draft) },
  analysis: {
    mosaicSample: (projectId, sampleId) => invoke(channels.analysis.mosaicSample, projectId, sampleId),
    mosaicExport: (input) => invoke(channels.analysis.mosaicExport, input),
    providers: () => invoke(channels.analysis.providers),
    start: (v) => invoke(channels.analysis.start, v),
    search: (v) => invoke(channels.analysis.search, v),
    correct: (v) => invoke(channels.analysis.correct, v),
  },
  routeMap: { load: (id) => invoke(channels.routeMap.load, id) },
  cardNews: {
    preview: (plan) => invoke(channels.cardNews.preview, plan),
    list: () => invoke(channels.cardNews.list),
    load: (id) => invoke(channels.cardNews.load, id),
    save: (plan) => invoke(channels.cardNews.save, plan),
    chooseAsset: (kind) => invoke(channels.cardNews.chooseAsset, kind),
    export: (plan, frames) => invoke(channels.cardNews.export, plan, frames),
    job: (id) => invoke(channels.cardNews.job, id),
    cancel: (id) => invoke(channels.cardNews.cancel, id),
    reveal: (id) => invoke(channels.cardNews.reveal, id),
  },
  ...(process.argv.includes(DEVELOPMENT_MODE_ARGUMENT) ? { workbench } : {}),
  mobileBriefing: {
    status: () => invoke(channels.mobileBriefing.status),
    open: () => invoke(channels.mobileBriefing.open),
  },
  mode: process.argv.includes("--reels-demo") ? "demo" : "desktop",
  devBuild: process.argv.includes(DEV_BUILD_ARGUMENT),
  contentMedia: {
    list: (id, folder, offset) =>
      invoke(channels.contentMedia.list, id, folder, offset),
    thumbnail: (id, file) => invoke(channels.contentMedia.thumbnail, id, file),
    text: (id, file) => invoke(channels.contentMedia.text, id, file),
    open: (id, file, options) => invoke(channels.contentMedia.open, id, file, options),
    gif: (id, file) => invoke(channels.contentMedia.gif, id, file),
    slowmo: (id, file, options) => invoke(channels.contentMedia.slowmo, id, file, options),
  },
  terminalSetting: {
    get: () => invoke(channels.terminalSetting.get),
    set: (enabled) => invoke(channels.terminalSetting.set, enabled),
    relaunch: () => invoke(channels.terminalSetting.relaunch),
  },
  coverPreferences: { get: () => invoke(channels.coverPreferences.get), set: input => invoke(channels.coverPreferences.set, input) },
  clipUpload: { create: input => invoke(channels.clipUpload.create, input) },
  icloud: {
    configure: input => invoke(channels.icloud.configure, input),
    list: () => invoke(channels.icloud.list),
    status: paths => invoke(channels.icloud.status, { paths }),
    start: input => invoke(channels.icloud.start, input),
    get: id => invoke(channels.icloud.get, id),
    readiness: input => invoke(channels.icloud.readiness, input),
  },
  photosSync: {
    get: input => invoke(channels.photosSync.get, input),
    onChanged: callback => subscribe(events.photosSyncChanged, callback),
  },
  photosCatalog: {
    overview: () => invoke(channels.photosCatalog.overview),
    day: input => invoke(channels.photosCatalog.day, input),
    select: input => invoke(channels.photosCatalog.select, input),
    verify: input => invoke(channels.photosCatalog.verify, input),
  },
  request: (method, args = {}) => invoke(channels.photos.request, method, args),
  editor: {
    runtime: () => invoke(channels.editor.runtime),
    chooseVideo: () => invoke(channels.editor.chooseVideo),
    chooseCoverSource: () => invoke(channels.editor.chooseCoverSource),
    setCoverSource: (p, path) => invoke(channels.editor.setCoverSource, p, path),
    fromPhotos: (s) => invoke(channels.editor.fromPhotos, s),
    list: () => invoke(channels.editor.list),
    load: (id) => invoke(channels.editor.load, id),
    save: (p) => invoke(channels.editor.save, p),
    preview: (p, t, k, baseline) => invoke(channels.editor.preview, p, t, k, baseline),
    export: (p, target) => invoke(channels.editor.export, p, target),
    job: (id) => invoke(channels.editor.job, id),
    cancel: (id) => invoke(channels.editor.cancel, id),
    reveal: (id) => invoke(channels.editor.reveal, id),
    playbackCopy: (id) => invoke(channels.editor.playbackCopy, id),
  },
  agent: {
    reportContext: (context) => invoke(channels.agent.context, context),
    onProjectChanged: (callback) =>
      subscribe(events.projectChanged, callback),
    onProjectOpened: (callback) => subscribe(events.projectOpened, callback),
    onRenderStarted: (callback) => subscribe(events.renderStarted, callback),
  },
  saveDocument: (name, data) => invoke(channels.photos.saveDocument, name, data),
  openDocument: () => invoke(channels.photos.openDocument),
  chooseDestination: () => invoke(channels.photos.chooseDestination),
  imageURL: (p) => invoke(channels.photos.imageURL, p),
  projects: {
    merge: input => invoke(channels.projects.merge, input),
    linkEdit: input => invoke(channels.projects.linkEdit, input),
    listEdits: () => invoke(channels.projects.listEdits),
    progress: () => invoke(channels.projects.progress),
  },
  loadDashboard: () => invoke(channels.dashboard.load),
  saveDashboard: (value, revision) => invoke(channels.dashboard.save, value, revision),
  onDashboardChanged: (callback) => subscribe(events.dashboardChanged, callback),
  revealResource: (id, resource) => invoke(channels.dashboard.revealResource, id, resource),
  exportSnapshot: () => invoke(channels.snapshot.export),
  syncSnapshot: (url, token) => invoke(channels.snapshot.sync, url, token),
};
contextBridge.exposeInMainWorld("reels", bridge);
