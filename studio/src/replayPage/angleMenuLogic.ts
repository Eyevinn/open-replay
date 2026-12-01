// The angle menu (#57): the rules that need no React.

/** A camera of the running replay, as the menu lists it: its stream id and its name. */
export interface CameraChoice {
  streamId: string
  label: string
}

/**
 * The camera after `current` in the group's order, wrapping round: where `+ Add another angle` takes the new clip from. A current camera
 * that is not in the list (or none) gives the first. Null when there is no camera other than the current one to take.
 */
export function nextCamera(cameras: readonly CameraChoice[], current: string | null): CameraChoice | null {
  if (cameras.length === 0) return null
  const at = cameras.findIndex((c) => c.streamId === current)
  const next = cameras[(at + 1) % cameras.length]!
  return next.streamId === current ? null : next
}

/** The menu's left and top in the page's own pixels: under the button, kept inside the window. `zoom` is the page zoom (the button's rect is in zoomed pixels). */
export function menuPosition(button: { left: number; bottom: number }, menu: { width: number; height: number }, win: { width: number; height: number }, zoom: number): { left: number; top: number } {
  const z = zoom > 0 ? zoom : 1
  const maxLeft = win.width / z - menu.width - 4
  const left = Math.max(4, Math.min(button.left / z, maxLeft))
  const below = button.bottom / z + 2
  const top = below + menu.height > win.height / z - 4 ? Math.max(4, win.height / z - menu.height - 4) : below
  return { left, top }
}
