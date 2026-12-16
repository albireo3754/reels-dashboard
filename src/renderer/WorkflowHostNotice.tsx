import { useEffect, useState } from "react";

/**
 * Desktop only: why the app cannot use its workflow server (an outdated separate server or a
 * failed start). The blog tab's recall list, recommendations and chat and the cards' progress
 * all depend on it, so the app shell shows it on every screen.
 */
export function WorkflowHostNotice() {
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    // Re-read: the first read can come before the main process answers, and a shared server
    // can be replaced by an outdated one later.
    const read = () =>
      void window.reels?.workflow
        ?.hostStatus?.()
        .then((status) => {
          if (!active) return;
          setMessage(
            status.state === "stale" || status.state === "error"
              ? (status.message ?? "워크플로 서버에 연결하지 못했어요.")
              : "",
          );
        })
        .catch(() => {});
    read();
    const timer = window.setInterval(read, 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  return message ? (
    <div className="alert error" role="alert">
      {message}
    </div>
  ) : null;
}
