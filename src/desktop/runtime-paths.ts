import path from "node:path";

/** What Electron and the environment say about this run. The caller reads them, so a test can pass its own. */
export interface RuntimeLocation {
  /** `app.isPackaged`: the installed app takes its helpers from resourcesPath, a source build from appPath. */
  packaged: boolean;
  resourcesPath: string;
  appPath: string;
  home: string;
  /** PHOTOSINDEX_EXPORT_ROOT, as given. */
  exportRoot: string | undefined;
}

export type RuntimePaths = ReturnType<typeof runtimePaths>;

/** Every file and folder that depends on how the app runs. Nothing here checks that it exists. */
export function runtimePaths({ packaged, resourcesPath, appPath, home, exportRoot }: RuntimeLocation) {
  const bundled = (resource: string, source: string) =>
    packaged ? path.join(resourcesPath, resource) : path.join(appPath, source);
  const photosIndex = bundled("native", "native/photosindex/.build");
  const editorRuntime = bundled("editor-runtime", "native/editor-engine/.build/runtime");
  const icloudDrive = path.join(home, "Library/Mobile Documents/com~apple~CloudDocs");
  return {
    home,
    /** The built renderer, also served by the workflow and blog servers. */
    web: path.join(appPath, "dist"),
    restoreViewer: path.join(appPath, "dist-electron/blog-restore-viewer"),
    photosIndex,
    photosIndexApp: path.join(photosIndex, "PhotosIndex.app"),
    editsHelper: bundled("native/editsax", "native/editsax/.build/editsax"),
    editorRuntime,
    ffmpeg: path.join(editorRuntime, "bin/ffmpeg"),
    ffprobe: path.join(editorRuntime, "bin/ffprobe"),
    slowmo: path.join(editorRuntime, "bin/reels-slowmo"),
    /** The checkout that the development workspace and the call-shorts pipeline run in. */
    sourceFolder: packaged ? path.join(home, "side/reels-dashboard") : appPath,
    /** The CLI that the installed app links into the user's PATH. */
    cliBundle: path.join(resourcesPath, "cli/reels.mjs"),
    icloudDrive,
    exportRoot,
    /** Where exports go unless PHOTOSINDEX_EXPORT_ROOT names another folder. Kept as given, so it may be relative. */
    exportFolder: exportRoot ?? path.join(icloudDrive, "Naver Clip"),
  };
}
