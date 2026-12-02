/**
 * The terminal panel height the user dragged to. null means the stylesheet default
 * (workbench.css --dev-panel-height). The CSS keeps the stored height inside the window.
 */
const HEIGHT_KEY = "reels.workbench.panelHeight";
export const PANEL_MIN_HEIGHT = 160;
/** Room kept above the panel for the top bar, so the panel can never cover it. */
export const PANEL_TOP_RESERVE = 96;
/** Keyboard steps of the resize handle. */
export const PANEL_KEY_STEP = 24;

export function clampPanelHeight(height: number, viewportHeight: number): number {
  const max = Math.max(PANEL_MIN_HEIGHT, viewportHeight - PANEL_TOP_RESERVE);
  return Math.round(Math.min(max, Math.max(PANEL_MIN_HEIGHT, height)));
}

export function savedPanelHeight(): number | null {
  try {
    const value = Number(globalThis.localStorage?.getItem(HEIGHT_KEY));
    return Number.isFinite(value) && value >= PANEL_MIN_HEIGHT ? Math.round(value) : null;
  } catch {
    return null;
  }
}

export function savePanelHeight(height: number | null): void {
  try {
    if (height === null) globalThis.localStorage?.removeItem(HEIGHT_KEY);
    else globalThis.localStorage?.setItem(HEIGHT_KEY, String(Math.round(height)));
  } catch {
    // Storage may be unavailable; the height then lasts until the window reloads.
  }
}
