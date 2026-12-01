// Where the dialog and the pop-up box open (mockup: `placeAtClick`). Pure, so it can be tested without a layout engine.

/** A pointerdown counts for this long: a dialog opened later than that came from the keyboard, not from the click. */
export const CLICK_WINDOW_MS = 800
export const DIALOG_WIDTH = 420
/** Room left on each side when the box is narrowed to fit inside a panel (24 px in all). */
export const PANEL_GAP = 24
/** The box is kept at least this far inside the window. */
export const WINDOW_MARGIN = 8

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}
export interface Size {
  width: number
  height: number
}
export interface LastPointer {
  target: EventTarget | null
  at: number
}

/** The panel a click landed in, if that click is recent enough; otherwise null (centre in the window). */
export function panelForClick(last: LastPointer | null, now: number, selector = '.rp-panel'): Element | null {
  if (!last || now - last.at >= CLICK_WINDOW_MS) return null
  const el = last.target
  return el instanceof Element ? el.closest(selector) : null
}

/** The box's width: the smaller of 420 px and the panel's width minus 24 px. */
export const dialogWidth = (panelWidth: number): number => Math.min(DIALOG_WIDTH, panelWidth - PANEL_GAP)

/** The box's top left, centred on the panel and kept `margin` px inside the window. `box` is measured at its final width. */
export function dialogPosition(panel: Rect, box: Size, win: Size, margin = WINDOW_MARGIN): { left: number; top: number } {
  const clamp = (v: number, size: number, avail: number) => Math.max(margin, Math.min(avail - size - margin, v))
  return {
    left: clamp(panel.left + (panel.width - box.width) / 2, box.width, win.width),
    top: clamp(panel.top + (panel.height - box.height) / 2, box.height, win.height),
  }
}

/** The right-click menu's top left: moved left or up so that it stays `margin` px inside the window. */
export function menuPosition(x: number, y: number, size: Size, win: Size, margin = WINDOW_MARGIN): { left: number; top: number } {
  return {
    left: Math.max(margin, Math.min(win.width - size.width - margin, x)),
    top: Math.max(margin, Math.min(win.height - size.height - margin, y)),
  }
}
