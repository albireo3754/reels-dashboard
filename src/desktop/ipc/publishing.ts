import { app, shell, powerMonitor } from "electron";
import { EditsFinalShare } from "../../backend/publishing/edits-final-share";
import { publishInstagram } from "../../backend/publishing/instagram-publish";
import { instagramCode } from "../../domain/insights/instagram-insights";
import type { EditsConnectionStatus } from "../../domain/publishing/edits-final-share";
import { icloudStatusInput } from "../../domain/publishing/icloud-delivery";
import type { InstagramPublishInput } from "../../domain/publishing/instagram-publish";
import { channels } from "../../middleware/ipc/channels";
import { EditsShareSession } from "../windows/edits-share-session";
import type { Handle, IpcContext } from "./register";

/** Returns the Instagram publisher that the agent tools use; only a real macOS run has one. */
export function registerPublishing(handle: Handle, {
  store, editsNative, edits, agentSession, coverPreferences, instagramInsights, refreshInstagramInsights,
  createClipBundle, icloudDelivery, root, fixture, shutdown,
}: IpcContext) {
  handle(channels.coverPreferences.get, () => coverPreferences.get());
  handle(channels.coverPreferences.set, (input: unknown) => coverPreferences.set(input));
  handle(channels.clipUpload.create, createClipBundle);

  handle(channels.icloud.status, (value: unknown) => icloudDelivery.status(icloudStatusInput.parse(value).paths));
  handle(channels.icloud.list, () => icloudDelivery.list());
  handle(channels.icloud.configure, (input: unknown) => {
    agentSession.assertWritable();
    return icloudDelivery.configure(input);
  });
  handle(channels.icloud.start, (input: unknown) => {
    agentSession.assertWritable();
    return icloudDelivery.start(input);
  });
  handle(channels.icloud.get, (jobId: string) => icloudDelivery.get(jobId));
  handle(channels.icloud.readiness, (input: unknown) => icloudDelivery.readiness(input));

  if (fixture || process.platform !== "darwin") return undefined;
  const session = new EditsShareSession(powerMonitor);
  const share = new EditsFinalShare(root, editsNative,
    async (id) => (await store.load()).projects.find((project) => project.id === id), session);
  const publisher = (input: InstagramPublishInput): Promise<unknown> => shutdown.track(async () => {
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
  handle(channels.editsFinalShare.connectionStatus, () => shutdown.track(async (): Promise<EditsConnectionStatus> => {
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
  handle(channels.editsFinalShare.openPermissionSettings, (pane: unknown) => {
    const anchor = pane === "accessibility" ? "Privacy_Accessibility"
      : pane === "screen-recording" ? "Privacy_ScreenCapture" : null;
    if (!anchor) throw new Error("Invalid Edits permission pane");
    if (session.blocked) throw new Error("Unlock the Mac before opening System Settings");
    return shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${anchor}`);
  });
  handle(channels.editsFinalShare.preview, (id: unknown) =>
    shutdown.track(() => share.preview(textArgument(id))));
  handle(channels.editsFinalShare.applyCaption, (id: unknown, token: unknown, caption: unknown) =>
    shutdown.track(() => share.applyCaption(textArgument(id), textArgument(token), caption)));
  handle(channels.editsFinalShare.confirm, (id: unknown, token: unknown) =>
    shutdown.track(() => share.confirm(textArgument(id), textArgument(token))));
  handle(channels.editsFinalShare.recheck, (id: unknown) =>
    shutdown.track(() => share.recheck(textArgument(id))));
  handle(channels.editsFinalShare.cancel, (token: unknown) => share.cancel(textArgument(token)));

  app.once("will-quit", () => session.invalidate());
  return publisher;
}
