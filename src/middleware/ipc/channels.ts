// The one list of names between the dashboard window and the main process. preload.ts calls them and
// src/desktop/ipc answers them, so neither side writes a name of its own.

/** Calls from the window, grouped as in DashboardBridge under the domain whose file registers them. */
export const channels = {
  operations: { read: "operations:read" },
  monitoring: { read: "monitoring:read" },
  // content
  dashboard: { load: "loadDashboard", save: "saveDashboard", revealResource: "revealResource" },
  projects: {
    merge: "projects:merge", linkEdit: "projects:linkEdit", listEdits: "projects:listEdits",
    progress: "projects:progress",
  },
  contentMedia: {
    list: "contentMedia:list", thumbnail: "contentMedia:thumbnail", text: "contentMedia:text",
    open: "contentMedia:open", gif: "contentMedia:gif", slowmo: "contentMedia:slowmo",
  },
  // photos
  photos: {
    request: "request", saveDocument: "saveDocument", openDocument: "openDocument",
    chooseDestination: "chooseDestination", imageURL: "imageURL",
  },
  photosSync: { get: "photosSync:get" },
  photosCatalog: {
    overview: "photosCatalog:overview", day: "photosCatalog:day", select: "photosCatalog:select",
    verify: "photosCatalog:verify",
  },
  routeMap: { load: "routeMap:load" },
  // editing
  editor: {
    runtime: "editor:runtime", chooseVideo: "editor:chooseVideo", chooseCoverSource: "editor:chooseCoverSource",
    setCoverSource: "editor:setCoverSource", fromPhotos: "editor:fromPhotos", list: "editor:list",
    load: "editor:load", save: "editor:save", preview: "editor:preview", export: "editor:export", job: "editor:job",
    cancel: "editor:cancel", reveal: "editor:reveal", playbackCopy: "editor:playbackCopy",
  },
  cardNews: {
    list: "cardNews:list", load: "cardNews:load", save: "cardNews:save", chooseAsset: "cardNews:chooseAsset",
    preview: "cardNews:preview", export: "cardNews:export", job: "cardNews:job", cancel: "cardNews:cancel",
    reveal: "cardNews:reveal",
  },
  agent: { context: "agent:context" },
  executionLogs: { list: "executionLogs:list" },
  // publishing
  coverPreferences: { get: "cover-preferences:get", set: "cover-preferences:set" },
  clipUpload: { create: "clip-upload:create" },
  icloud: {
    status: "icloud:status", list: "icloud:list", configure: "icloud:configure", start: "icloud:start",
    get: "icloud:get", readiness: "icloud:readiness",
  },
  editsFinalShare: {
    connectionStatus: "editsFinalShare:connectionStatus",
    openPermissionSettings: "editsFinalShare:openPermissionSettings", preview: "editsFinalShare:preview",
    applyCaption: "editsFinalShare:applyCaption", confirm: "editsFinalShare:confirm",
    recheck: "editsFinalShare:recheck", cancel: "editsFinalShare:cancel",
  },
  // blog
  blog: {
    canonicalProjects: "blog:canonicalProjects", canonicalIssues: "blog:canonicalIssues",
    openCanonical: "blog:openCanonical", closeCanonical: "blog:closeCanonical", readDocument: "blog:readDocument",
    results: "blog:results", readResult: "blog:readResult", previewResult: "blog:previewResult",
    addResult: "blog:addResult", extract: "blog:extract", removeResult: "blog:removeResult",
    extractDirectory: "blog:extractDirectory", chooseExtractDirectory: "blog:chooseExtractDirectory",
    load: "blog:load", save: "blog:save",
  },
  // transcription
  episodeTranscription: { run: "episodeTranscription:run" },
  callShorts: {
    status: "callShorts:status", previewNotes: "callShorts:previewNotes",
    transcribeNotes: "callShorts:transcribeNotes", revealNotesOutput: "callShorts:revealNotesOutput",
  },
  meetingNotes: { transcribe: "meetingNotes:transcribe", summarize: "meetingNotes:summarize" },
  // analysis
  analysis: {
    mosaicSample: "analysis:mosaicSample", mosaicExport: "analysis:mosaicExport", providers: "analysis:providers",
    start: "analysis:start", search: "analysis:search", correct: "analysis:correct",
  },
  // workflow
  workflow: { request: "workflow:request", hostStatus: "workflow:hostStatus" },
  // planning
  planning: { get: "planning:get", update: "planning:update" },
  // autopilot
  autopilot: { get: "autopilot:get" },
  // insights
  youtube: { get: "youtube:get", refresh: "youtube:refresh", watch: "youtube:watch", connect: "youtube:connect" },
  instagram: {
    get: "instagram:get", topics: "instagram:topics", refresh: "instagram:refresh", connect: "instagram:connect",
  },
  // credit
  apiCredits: {
    list: "apiCredits:list", record: "apiCredits:record",
    keys: "apiCredits:keys", saveKey: "apiCredits:saveKey", removeKey: "apiCredits:removeKey",
  },
  // workbench
  workbench: {
    state: "workbench:state", start: "workbench:start", snapshot: "workbench:snapshot", write: "workbench:write",
    resize: "workbench:resize", stop: "workbench:stop", remove: "workbench:remove", close: "workbench:close",
    setTerminalBackend: "workbench:setTerminalBackend", reattach: "workbench:reattach",
    chooseWorkspace: "workbench:chooseWorkspace", openPreview: "workbench:openPreview",
    hideWindow: "workbench:hideWindow",
  },
  terminalSetting: { get: "terminal-setting:get", set: "terminal-setting:set", relaunch: "terminal-setting:relaunch" },
  muse: { paired: "muse:paired", send: "muse:send", stop: "muse:stop" },
  // briefing
  mobileBriefing: { status: "mobileBriefing:status", open: "mobileBriefing:open" },
  snapshot: { export: "exportSnapshot", sync: "syncSnapshot" },
} as const;

/** What the main process sends to the window. */
export const events = {
  projectChanged: "agent:project-changed",
  projectOpened: "agent:project-opened",
  renderStarted: "agent:render-started",
  blogExtractProgress: "blog:extract-progress",
  blogResultsChanged: "blog:results-changed",
  dashboardChanged: "dashboard:changed",
  instagramChanged: "instagram:changed",
  museReply: "muse:reply",
  photosSyncChanged: "photos-sync:changed",
  workbenchEvent: "workbench:event",
  workbenchShortcut: "workbench:shortcut",
} as const;

type Values<T> = T[keyof T];
export type Channel = Values<{ [Group in keyof typeof channels]: Values<(typeof channels)[Group]> }>;
export type EventName = Values<typeof events>;

/** The name a call has inside Electron. */
export const ipcName = (channel: Channel) => `reels:${channel}`;
