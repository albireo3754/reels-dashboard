import { dialog } from "electron";
import os from "node:os";
import path from "node:path";
import { instagramConnectionInput } from "../../domain/insights/instagram-insights";
import { emptyYoutubeState } from "../../domain/insights/youtube-metrics";
import { readMonitoring } from "../../backend/insights/monitoring";
import { channels } from "../../middleware/ipc/channels";
import type { Handle, IpcContext } from "./register";

export function registerInsights(handle: Handle, {
  activity, demo, instagramInsights, youtubeMetrics, youtube, refreshInstagramInsights, fixture, window, root, backgroundQA,
}: IpcContext) {
  // Read-only: the warehouse is rebuilt by `reels warehouse sync`, never from this screen.
  handle(channels.monitoring.read, (input: unknown) =>
    readMonitoring(root, { days: (input as { days?: unknown } | undefined)?.days, demo: fixture || backgroundQA }));
  handle(channels.youtube.get, (input: unknown) => youtube.get(input));
  handle(channels.youtube.refresh, () => youtube.refresh());
  handle(channels.youtube.watch, (watch: unknown) => youtube.setWatch(watch));
  handle(channels.youtube.connect, async () => {
    if (fixture) return emptyYoutubeState();
    const selected = await dialog.showOpenDialog({
      title: "YouTube 조회용 인증 파일 선택 (authorized user JSON)",
      properties: ["openFile", "showHiddenFiles"],
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    return youtubeMetrics.connect(selected.filePaths[0]);
  });

  handle(channels.instagram.get, (input: unknown) => fixture ? demo.instagramInsights!.get() : instagramInsights.get(input ?? {}));
  handle(channels.instagram.topics, (input: unknown) => fixture ? demo.instagramInsights!.setTopics(input as Record<string,string>) : instagramInsights.setTopics(input));
  handle(channels.instagram.refresh, refreshInstagramInsights);
  handle(channels.instagram.connect, async (value: unknown) => {
    const input = instagramConnectionInput.parse(value);
    if (fixture) return demo.instagramInsights!.connect(input);
    const selected = await dialog.showOpenDialog(window(), {
      title: "Instagram 조회 토큰 파일 선택",
      properties: ["openFile", "showHiddenFiles"],
      defaultPath: path.join(os.homedir(), ".private", "meta-ig-token"),
    });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const file = selected.filePaths[0];
    return activity.run(() => instagramInsights.connect(input, file));
  });
}
