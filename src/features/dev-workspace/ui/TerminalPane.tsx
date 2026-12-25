import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type {
  WorkbenchBridge,
  WorkbenchEvent,
} from "../../../domain/workbench/workbench";
import { terminalTheme } from "../../../shared/ui/terminal-theme";
import { namesSgrMouse, sgrWheelReports, wheelSteps } from "../model/wheel";
import "@xterm/xterm/css/xterm.css";

export function TerminalPane({
  api,
  id,
  active,
  inputEnabled = true,
  takeFocus = true,
}: {
  api: WorkbenchBridge;
  id: string;
  active: boolean;
  /** False for detached/exited sessions: the host rejects their input, so keystrokes are dropped quietly. */
  inputEnabled?: boolean;
  /** False while the user moves between tabs with the arrow keys: focus stays on the tab. */
  takeFocus?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const takeFocusRef = useRef(takeFocus);
  takeFocusRef.current = takeFocus;
  const inputRef = useRef(inputEnabled);
  inputRef.current = inputEnabled;
  useEffect(() => {
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "Menlo, monospace",
      scrollback: 4000,
      // Colors come from the --terminal-* tokens (tokens.css), never from this file.
      theme: terminalTheme(),
    });
    const fit = new FitAddon();
    terminalRef.current = term;
    fitRef.current = fit;
    term.loadAddon(fit);
    term.open(host.current!);
    let disposed = false,
      ready = false,
      sequence = 0;
    const pending: Extract<WorkbenchEvent, { type: "data" }>[] = [];
    const report = (e: unknown) => {
      if (!disposed) term.writeln(`\r\n[${String(e)}]`);
    };
    const apply = (event: Extract<WorkbenchEvent, { type: "data" }>) => {
      if (event.sequence <= sequence) return;
      sequence = event.sequence;
      term.write(event.data);
    };
    // Subscribe before requesting backlog, then skip already included events.
    const off = api.onEvent((event) => {
      if (event.type !== "data" || event.id !== id) return;
      if (ready) apply(event);
      else pending.push(event);
    });
    void api
      .snapshot(id)
      .then((snapshot) => {
        if (disposed) return;
        term.write(snapshot.output);
        sequence = snapshot.sequence;
        ready = true;
        pending.forEach(apply);
        pending.length = 0;
        if (
          activeRef.current &&
          host.current?.clientWidth &&
          host.current?.clientHeight
        ) {
          fit.fit();
          void api.resize(id, term.cols, term.rows).catch(report);
        }
      })
      .catch(report);
    const input = term.onData((data) => {
      if (activeRef.current && inputRef.current)
        void api.write(id, data).catch(report);
    });
    // Programs that track the mouse get one wheel report per cell height scrolled (see model/wheel).
    // Only SGR encoding is generated here; any other encoding keeps xterm's own reports.
    let sgrMouse = false;
    let wheelPartial = 0;
    const sgrOn = term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (namesSgrMouse(params)) sgrMouse = true;
      return false;
    });
    const sgrOff = term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (namesSgrMouse(params)) sgrMouse = false;
      return false;
    });
    term.attachCustomWheelEventHandler((event) => {
      if (
        !sgrMouse ||
        term.modes.mouseTrackingMode === "none" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return true;
      const screen = host.current?.querySelector(".xterm-screen");
      const box = screen?.getBoundingClientRect();
      if (!box?.height || !box.width) return true;
      const { steps, partial } = wheelSteps(
        event,
        box.height / term.rows,
        term.rows,
        wheelPartial,
      );
      wheelPartial = partial;
      const cell = (offset: number, size: number, count: number) =>
        Math.min(count, Math.max(1, Math.floor((offset / size) * count) + 1));
      const data = sgrWheelReports(
        steps,
        cell(event.clientX - box.left, box.width, term.cols),
        cell(event.clientY - box.top, box.height, term.rows),
      );
      if (data) term.input(data, false);
      event.preventDefault();
      return false;
    });
    const resized = term.onResize(({ cols, rows }) => {
      if (activeRef.current) void api.resize(id, cols, rows).catch(report);
    });
    const observer = new ResizeObserver(() => {
      if (
        activeRef.current &&
        host.current?.clientWidth &&
        host.current?.clientHeight
      )
        fit.fit();
    });
    observer.observe(host.current!);
    return () => {
      disposed = true;
      off();
      input.dispose();
      sgrOn.dispose();
      sgrOff.dispose();
      resized.dispose();
      observer.disconnect();
      term.dispose();
      terminalRef.current = null;
      fitRef.current = null;
    };
  }, [api, id]);
  // After a reattach the host attaches a fresh PTY: give it the current size.
  const wasEnabled = useRef(inputEnabled);
  useEffect(() => {
    const becameEnabled = inputEnabled && !wasEnabled.current;
    wasEnabled.current = inputEnabled;
    if (!becameEnabled || !activeRef.current) return;
    const term = terminalRef.current;
    if (host.current?.clientWidth && host.current?.clientHeight)
      fitRef.current?.fit();
    if (term) void api.resize(id, term.cols, term.rows).catch(() => {});
  }, [api, id, inputEnabled]);
  useEffect(() => {
    if (active) {
      const frame = requestAnimationFrame(() => {
        if (host.current?.clientWidth && host.current?.clientHeight)
          fitRef.current?.fit();
        if (takeFocusRef.current) terminalRef.current?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
    terminalRef.current?.blur();
  }, [active]);
  return (
    <div
      ref={host}
      className="dev-terminal"
      data-session-id={id}
      aria-label="개발 터미널"
    />
  );
}
