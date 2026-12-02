/**
 * Mouse-wheel reports for programs that track the mouse (herdr, Claude Code, Codex, vim…).
 *
 * xterm.js sends one report per wheel event however far it moved, and scales trackpad deltas by
 * 0.3, so a trackpad swipe of ~50px yields a single report and those programs barely scroll.
 * Native macOS terminals send about one report per cell height of scrolling; this does the same.
 */

const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

export type WheelInput = {
  deltaY: number;
  deltaMode: number;
};

/**
 * Turns one wheel event into a whole number of report steps (negative = up), carrying the
 * remainder in `partial`. A change of direction drops the remainder so a reversal acts at once.
 */
export function wheelSteps(
  event: WheelInput,
  cellHeight: number,
  rows: number,
  partial: number,
): { steps: number; partial: number } {
  if (!event.deltaY || !(cellHeight > 0)) return { steps: 0, partial };
  const lines =
    event.deltaMode === DOM_DELTA_PAGE
      ? event.deltaY * rows
      : event.deltaMode === DOM_DELTA_LINE
        ? event.deltaY
        : event.deltaY / cellHeight;
  const carried = Math.sign(partial) === Math.sign(lines) ? partial : 0;
  const total = carried + lines;
  const steps = Math.trunc(total) || 0;
  // One screenful per event at most, so a runaway delta cannot flood the program.
  const limit = Math.max(1, rows);
  return {
    steps: Math.max(-limit, Math.min(limit, steps)) || 0,
    partial: total - steps,
  };
}

/** SGR (DECSET 1006) wheel reports at a 1-based cell: button 64 is up, 65 is down. */
export function sgrWheelReports(steps: number, col: number, row: number): string {
  if (!steps) return "";
  const button = steps < 0 ? 64 : 65;
  return `\x1b[<${button};${col};${row}M`.repeat(Math.abs(steps));
}

/** Whether a DECSET/DECRST parameter list names SGR mouse encoding (1006). */
export const namesSgrMouse = (params: readonly (number | number[])[]) =>
  params.some((param) => (Array.isArray(param) ? param.includes(1006) : param === 1006));
