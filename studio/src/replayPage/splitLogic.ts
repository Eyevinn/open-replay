// The split between the left and the right side of the replay page (#151): what the operator drags, and the rules
// that keep it inside what each side needs. Pure: no DOM, so it is tested without a layout.
import { read, write } from './viewerPrefs'

/** The space between two columns of `main`, and so the handle's width. */
export const SPLIT_GAP = 12
/** The Speed column when it is a column of its own (`spd`, panelsLogic.ts): outside the split. */
export const SPEED_COLUMN = 60
/** The right side is never narrower than this (design px), a floor: `minRight` raises it to what the Library tab row needs. */
export const MIN_RIGHT_SIDE = 440
/** What an arrow key moves the split, in design px. */
export const KEY_STEP = 20
/** The default split, left 1.58 : right 1 (as `gridFor` has always had it), as the left side's share of the room. */
export const DEFAULT_SHARE = 1.58 / 2.58

const KEY = 'open-replay.replay.split'

/** The saved left share, or null (the default) when none is saved or it is not a fraction between 0 and 1. */
export function loadSplit(): number | null {
  const v = read(KEY)
  if (v === null || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) && n > 0 && n < 1 ? n : null
}
/** Saves the left share; null forgets it (back to the default). */
export const saveSplit = (share: number | null) => write(KEY, share === null ? '' : String(share))

/**
 * The room the split divides: the width of `main` inside its padding, less the gap between the two columns and, when
 * Speed is a column of its own, that column and its gap.
 */
export const splitRoom = (contentWidth: number, speedColumn: boolean): number =>
  contentWidth - SPLIT_GAP - (speedColumn ? SPEED_COLUMN + SPLIT_GAP : 0)

/**
 * The narrowest the left side can be so that the transport row never clips: the row's buttons side by side with their
 * gaps, plus what the left column has around the row (padding, the Speed column beside it).
 */
export const transportMinLeft = (buttonWidths: number[], gap: number, chrome: number): number =>
  Math.ceil(buttonWidths.reduce((a, b) => a + b, 0) + gap * Math.max(0, buttonWidths.length - 1) + Math.max(0, chrome))

/**
 * The narrowest the right side can be so that the Library tab row never clips (#159): the larger of the floor
 * (`MIN_RIGHT_SIDE`) and the tabs side by side with their gaps, plus what the right column has around the row (padding).
 */
export const minRight = (tabWidths: number[], gap: number, chrome: number): number =>
  Math.max(MIN_RIGHT_SIDE, Math.ceil(tabWidths.reduce((a, b) => a + b, 0) + gap * Math.max(0, tabWidths.length - 1) + Math.max(0, chrome)))

export interface Clamped {
  /** The left share to show. */
  share: number
  /** The stop the wanted share ran into, if any. */
  stop: 'left' | 'right' | null
}

/**
 * Keeps a left share inside both minimums. `minLeft` and `minRight` are design px, `room` the room being divided.
 * When the room is too small for both, they share it in the proportion of their minimums. No room measured (0): the share stays.
 */
export function clampSplit(share: number, room: number, minLeft: number, minRight: number): Clamped {
  if (!(room > 0)) return { share, stop: null }
  if (minLeft + minRight >= room) return { share: minLeft / (minLeft + minRight), stop: null }
  const px = share * room
  if (px < minLeft) return { share: minLeft / room, stop: 'left' }
  if (px > room - minRight) return { share: (room - minRight) / room, stop: 'right' }
  return { share, stop: null }
}

/**
 * The share a drag asks for: the left width the drag started with plus the pointer's movement. The pointer moves in
 * window px, the page is zoomed (CSS zoom), so the movement is divided by the zoom to get design px.
 */
export const shareFromDrag = (startLeft: number, movedPx: number, zoom: number, room: number): number =>
  room > 0 ? (startLeft + movedPx / (zoom > 0 ? zoom : 1)) / room : 0

/** The share after a key press: `deltaPx` more (or less) design px for the left side. */
export const shareFromKey = (leftPx: number, deltaPx: number, room: number): number => (room > 0 ? (leftPx + deltaPx) / room : 0)

/** The split as the two whole percentages the drag label shows, like `62 / 38`. */
export function percentLabel(share: number): string {
  const l = Math.round(share * 100)
  return `${l} / ${100 - l}`
}

/** The two columns of the split as CSS `fr` values. They add up to 100, so the columns always fill the room. */
export function splitColumns(share: number): [string, string] {
  const l = Math.round(share * 10000) / 100
  return [`${l}fr`, `${Math.round((100 - l) * 100) / 100}fr`]
}

/** Whether the handle shows: both sides have a panel, and this is neither a popped-out window nor a phone-width page. */
export const handleShows = (shown: { library: boolean; output: boolean }, popped: boolean, phone: boolean): boolean =>
  !popped && !phone && (shown.library || shown.output)
