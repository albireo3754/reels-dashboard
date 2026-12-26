import assert from "node:assert/strict";
import { test } from "node:test";
import { runtimePaths } from "../../src/desktop/runtime-paths";

const source = {
  packaged: false,
  resourcesPath: "/electron/Resources",
  appPath: "/checkout",
  home: "/home/user",
  exportRoot: undefined,
};
const installed = { ...source, packaged: true, resourcesPath: "/App/Resources", appPath: "/App/Resources/app.asar" };

test("a source build takes its helpers from the checkout", () => {
  assert.deepEqual(runtimePaths(source), {
    home: "/home/user",
    web: "/checkout/dist",
    restoreViewer: "/checkout/dist-electron/blog-restore-viewer",
    photosIndex: "/checkout/native/photosindex/.build",
    photosIndexApp: "/checkout/native/photosindex/.build/PhotosIndex.app",
    editsHelper: "/checkout/native/editsax/.build/editsax",
    editorRuntime: "/checkout/native/editor-engine/.build/runtime",
    ffmpeg: "/checkout/native/editor-engine/.build/runtime/bin/ffmpeg",
    ffprobe: "/checkout/native/editor-engine/.build/runtime/bin/ffprobe",
    slowmo: "/checkout/native/editor-engine/.build/runtime/bin/reels-slowmo",
    sourceFolder: "/checkout",
    cliBundle: "/electron/Resources/cli/reels.mjs",
    icloudDrive: "/home/user/Library/Mobile Documents/com~apple~CloudDocs",
    exportRoot: undefined,
    exportFolder: "/home/user/Library/Mobile Documents/com~apple~CloudDocs/Naver Clip",
  });
});

test("the installed app takes its helpers from its resources and the web files from the archive", () => {
  assert.deepEqual(runtimePaths(installed), {
    home: "/home/user",
    web: "/App/Resources/app.asar/dist",
    restoreViewer: "/App/Resources/app.asar/dist-electron/blog-restore-viewer",
    photosIndex: "/App/Resources/native",
    photosIndexApp: "/App/Resources/native/PhotosIndex.app",
    editsHelper: "/App/Resources/native/editsax",
    editorRuntime: "/App/Resources/editor-runtime",
    ffmpeg: "/App/Resources/editor-runtime/bin/ffmpeg",
    ffprobe: "/App/Resources/editor-runtime/bin/ffprobe",
    slowmo: "/App/Resources/editor-runtime/bin/reels-slowmo",
    sourceFolder: "/home/user/side/reels-dashboard",
    cliBundle: "/App/Resources/cli/reels.mjs",
    icloudDrive: "/home/user/Library/Mobile Documents/com~apple~CloudDocs",
    exportRoot: undefined,
    exportFolder: "/home/user/Library/Mobile Documents/com~apple~CloudDocs/Naver Clip",
  });
});

test("PHOTOSINDEX_EXPORT_ROOT replaces the export folder as given", () => {
  for (const exportRoot of ["/exports/", "relative", ""]) {
    const paths = runtimePaths({ ...source, exportRoot });
    assert.equal(paths.exportFolder, exportRoot);
    assert.equal(paths.exportRoot, exportRoot);
  }
});
