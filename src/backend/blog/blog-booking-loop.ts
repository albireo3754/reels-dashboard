import type { ContentLibrary } from "../content";
import type { LocalStore } from "../storage/local-store";
import { blogPublishWebhook } from "./blog-publish-webhook";
import { blogBookingChecker } from "./scheduled-blog-publications";

export interface BlogBookingLoopOptions {
  store: LocalStore;
  setPublication: ContentLibrary["setPublication"];
  /** The app is quitting: no check starts and no timer is set. */
  closing(): boolean;
}

/**
 * Checks booked blog posts and sends the waiting "published" notifications: once now, then at least once
 * a minute until `stop`. One check runs at a time.
 */
export function startBlogBookingLoop({ store, setPublication, closing }: BlogBookingLoopOptions) {
  let timer: NodeJS.Timeout | undefined;
  let checking = false;
  let catchUp = true;
  const webhook = blogPublishWebhook(store);
  const tick = blogBookingChecker(store, setPublication, { published: webhook.enqueue });
  const check = async () => {
    if (checking || closing()) return;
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
      if (!closing())
        timer = setTimeout(check, Math.min(60_000, Math.max(1_000, wakeAt - Date.now())));
    }
  };
  void check();
  return {
    /** Checks every overdue booking at once. After the Mac slept, the timer alone would be late. */
    wake() {
      catchUp = true;
      void check();
    },
    stop() {
      clearTimeout(timer);
    },
  };
}
