import { dialog } from "electron";
import { channels } from "../../middleware/ipc/channels";
import { handleMethods, type Handle, type IpcContext } from "./register";

export function registerAnalysis(handle: Handle, { analysis, window }: IpcContext) {
  const { mosaicSample, mosaicExport, ...analysisMethods } = channels.analysis;
  handleMethods(handle, analysisMethods, analysis);
  handle(mosaicSample, (projectId, sampleId) => analysis.mosaicSample(projectId, sampleId));
  handle(mosaicExport, async (input) => {
    const result = await dialog.showSaveDialog(window(), { defaultPath: "mosaic.png", filters: [{ name: "PNG 이미지", extensions: ["png"] }] });
    if (result.canceled || !result.filePath) return null;
    return analysis.mosaicExport(input, result.filePath);
  });
}
