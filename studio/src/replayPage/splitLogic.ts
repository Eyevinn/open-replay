// The splits of the replay page: between the left and the right side (#151), and on each side between the upper and the
// lower part (#257). What the operator drags, and the rules that keep it inside what each part needs. Pure: no DOM, so it
// is tested without a layout.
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

/** The least a row of camera tiles is shown at (design px) when the Cameras strip is scaled to its panel (#257). */
export const MIN_TILE_ROW = 80
/** A tile row at its own size (angles.css: 184 px wide, 16:10). */
export const TILE_ROW = 115
/** The least of a list (clips, playlist, marks) left showing in the Library: about one row's worth of its top. */
export const MIN_LIST = 56

/** The keys of the three splits: left | right (#151), and upper | lower on the left and on the right side (#257). */
export const SPLIT_KEYS = {
  columns: 'open-replay.replay.split',
  left: 'open-replay.replay.split.left',
  right: 'open-replay.replay.split.right',
} as const

/** Marks a value the page wrote to hold a side where it was, not one the operator dragged to (see `isHeld`). */
const HELD = '~'

/** The saved share of the first part, or null (the default) when none is saved or it is not a fraction between 0 and 1. */
export function loadSplit(key: string = SPLIT_KEYS.columns): number | null {
  const v = read(key)?.replace(HELD, '')
  if (v === undefined || v.trim() === '') return null
  const n = Number(v)
  return Number.isFinite(n) && n > 0 && n < 1 ? n : null
}
/** Saves a share; null forgets it (back to the default). */
export const saveSplit = (share: number | null, key: string = SPLIT_KEYS.columns, held = false) =>
  write(key, share === null ? '' : `${held ? HELD : ''}${share}`)
/** Whether the saved share is only held in place (the right side while the left one was dragged), not dragged to. */
export const isHeld = (key: string): boolean => read(key)?.startsWith(HELD) ?? false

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

/**
 * Whether a side's upper / lower handle shows (#257): both parts of that side are there (left: the upper part is always
 * there, so Cameras; right: Library and Output), and this is neither a popped-out window nor a phone-width page.
 */
export const rowHandleShows = (side: 'left' | 'right', shown: { cameras: boolean; library: boolean; output: boolean }, popped: boolean, phone: boolean): boolean =>
  !popped && !phone && (side === 'left' ? shown.cameras : shown.library && shown.output)

/** The least height of the upper part: as it is now, less what the program picture can still give up (0 in Both, where the width sets it). */
export const minUpper = (upper: number, picture: number, minPicture: number): number => Math.ceil(upper - Math.max(0, picture - minPicture))

/**
 * The least height of the content of the Cameras panel: one row of tiles. `strip`: the height of the strip video and of one
 * tile on it (the strip is scaled to the panel, so each of its rows may shrink to `MIN_TILE_ROW`); else `tile`, the height
 * of a tile of its own.
 */
export function minCameraRow(strip: { height: number; tile: number } | null, tile: number): number {
  if (!strip) return tile > 0 ? tile : TILE_ROW
  const rows = strip.tile > 0 ? Math.max(1, Math.round(strip.height / strip.tile)) : 1
  return rows * MIN_TILE_ROW
}
