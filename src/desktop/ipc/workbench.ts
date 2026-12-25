import { app, dialog, shell } from "electron";
import path from "node:path";
import { MuseChat } from "../../backend/workbench/muse-chat";
import { resolveTerminalSetting } from "../../backend/workbench/terminal-setting";
import { PREVIEW_URL } from "../../backend/workbench/workbench";
import { channels, events } from "../../middleware/ipc/channels";
import { handleMethods, type Handle, type IpcContext } from "./register";

export function registerWorkbench(handle: Handle, {
  terminalSettings, developmentMode, workbench, workbenchError, root, fixture, backgroundQA, window, emit, busy,
}: IpcContext) {
  let settingsError = workbenchError;
  if (workbench) {
    const { chooseWorkspace, openPreview, hideWindow, ...sessionMethods } = channels.workbench;
    handleMethods(
      (channel, fn) =>
        handle(channel, (...args) => {
          if (settingsError)
            throw new Error(
              "개발 작업공간 설정을 읽지 못했어요. 소스 폴더를 다시 연결해주세요.",
            );
          return fn(...args);
        }),
      sessionMethods,
      workbench,
    );
    handle(chooseWorkspace, async () => {
      const result = await dialog.showOpenDialog(window(), {
        title: "Reels Dashboard 소스 폴더",
        properties: ["openDirectory"],
      });
      if (result.canceled) return workbench.state();
      const state = await workbench.chooseWorkspace(result.filePaths[0]);
      settingsError = undefined;
      return state;
    });
    handle(openPreview, () => shell.openExternal(PREVIEW_URL));
    handle(hideWindow, () => window().hide());
  }

  const terminalSetting = async () =>
    resolveTerminalSetting(process.env, await terminalSettings.get(), developmentMode);
  handle(channels.terminalSetting.get, terminalSetting);
  handle(channels.terminalSetting.set, async (enabled: unknown) => {
    await terminalSettings.set(enabled);
    return terminalSetting();
  });
  handle(channels.terminalSetting.relaunch, () => {
    if (busy())
      throw new Error("진행 중인 작업이 끝난 뒤 다시 시작해주세요.");
    app.relaunch();
    app.quit();
  });

  if (!fixture && process.platform === "darwin") {
    const muse = new MuseChat(backgroundQA ? path.join(root, "muse-qa") : undefined);
    handle(channels.muse.paired, () => muse.paired());
    handle(channels.muse.send, async (message: unknown, id: unknown) => {
      if (typeof id !== "string" || id.length !== 36) return { status: "invalid" };
      let reply = "";
      const status = await muse.send(message, text => {
        reply = text;
        emit(events.museReply, { id, text });
      });
      // A fast invoke can resolve before the last streaming event is dispatched.
      return { status, reply };
    });
    handle(channels.muse.stop, () => muse.stop());
    app.on("before-quit", () => muse.stop());
  }
}
