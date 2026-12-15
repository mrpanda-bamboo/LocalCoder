// How the sidebar, the chat and the right-hand panel share the window.
// The chat keeps at least MAIN_MIN pixels; the panel gives way first, then the
// sidebar, and when even that is not enough they float over the chat instead.

export const SIDEBAR_W = 288;
export const RAIL_W = 52;
export const RAIL_W_SMALL = 44;
export const MAIN_MIN = 440;
export const PANE_MIN = 320;
export const PANE_DEFAULT = 460;
/** Share of the space next to the sidebar that a new panel takes. */
export const PANE_SHARE_DEFAULT = 0.4;
export const NARROW = 900;
/** the panel never takes more than this share of the room beside the sidebar */
export const PANE_SHARE = 0.65;

export interface Layout {
  /** an open sidebar floats over the chat instead of taking room */
  sidebarFloats: boolean;
  /** the panel covers the whole window instead of sitting beside the chat */
  paneFloats: boolean;
  /** the panel's width when it sits beside the chat */
  paneWidth: number;
  /** the widest the panel may be dragged */
  paneMax: number;
  /** the room the chat column gets */
  mainWidth: number;
}

export function fitLayout(win: number, sidebarOpen: boolean, paneOpen: boolean, paneWant: number): Layout {
  const narrow = win <= NARROW;
  const sidebarFloats = narrow || win - SIDEBAR_W - (paneOpen ? PANE_MIN : 0) < MAIN_MIN;
  const rail = win <= 600 ? RAIL_W_SMALL : RAIL_W;
  const side = sidebarOpen ? (sidebarFloats ? 0 : SIDEBAR_W) : rail;
  const room = win - side - MAIN_MIN;
  const paneFloats = paneOpen && (narrow || room < PANE_MIN);
  const paneMax = Math.max(PANE_MIN, Math.min(room, Math.floor((win - side) * PANE_SHARE)));
  const want = Number.isFinite(paneWant) && paneWant > 0 ? paneWant : PANE_DEFAULT;
  const paneWidth = Math.round(Math.max(PANE_MIN, Math.min(want, paneMax)));
  const mainWidth = win - side - (paneOpen && !paneFloats ? paneWidth : 0);
  return { sidebarFloats, paneFloats, paneWidth, paneMax, mainWidth };
}
