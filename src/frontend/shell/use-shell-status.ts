import { useCallback, useState } from "react";
import { errorMessage } from "../../shared/lib/errors";

/** The one operation under way and the message it left, shown above every screen. */
export function useShellStatus() {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** Runs one named operation at a time; a second one is ignored while the first is under way. */
  const run = useCallback(
    async (name: string, fn: () => Promise<void>) => {
      if (busy) return;
      setBusy(name);
      setError("");
      setNotice("");
      try {
        await fn();
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setBusy("");
      }
    },
    [busy],
  );
  return { busy, error, setError, notice, setNotice, run };
}
export type ShellStatus = ReturnType<typeof useShellStatus>;
