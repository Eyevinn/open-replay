// Which panels of the replay page show (#46), and the grid that arranges the ones that do.
import { read, write } from './viewerPrefs'
import { splitColumns } from './splitLogic'

/** The six panels of the strip, in the order of the strip. The timeline and transport are never hidden. */
export const PANELS = ['screens', 'speed', 'clip', 'cameras', 'library', 'output'] as const
export type PanelId = (typeof PANELS)[number]
/** Which panels show. */
export type Shown = Record<PanelId, boolean>

const KEY = 'open-replay.replay.hiddenPanels'

export const allShown = (): Shown => ({ screens: true, speed: true, clip: true, cameras: true, library: true, output: true })

/** Only `id` shows: what a popped-out window (#47) has. */
export const onlyShown = (id: PanelId): Shown => ({ screens: false, speed: false, clip: false, cameras: false, library: false, output: false, [id]: true })

/** The saved hidden set (a JSON list of panel ids), as the panels that show. Anything unreadable shows all. */
export function loadShown(): Shown {
  const shown = allShown()
  try {
    const list: unknown = JSON.parse(read(KEY) ?? '[]')
    if (Array.isArray(list)) for (const id of list) if ((PANELS as readonly unknown[]).includes(id)) shown[id as PanelId] = false
  } catch {
    // not JSON: show everything
  }
  return shown
}

/**
 * The Marks tab switch (#64). Not a grid panel, so not in `PANELS`: it only adds a tab. It has a flag of its own, not an
 * entry in the hidden list, so a browser that saved its panel choice before this change has it off.
 */
const MARKS_KEY = 'open-replay.replay.marksTab'
export const loadMarksOn = (): boolean => read(MARKS_KEY) === '1'
export const saveMarksOn = (on: boolean) => write(MARKS_KEY, on ? '1' : '0')

/**
 * The Hide menu switch (#72): the side menu is off the replay page. A flag of its own too, off when not stored, so a
 * browser that saved its panel list before this change still shows the menu.
 */
const HIDE_MENU_KEY = 'open-replay.replay.hideMenu'
export const loadHideMenu = (): boolean => read(HIDE_MENU_KEY) === '1'
export const saveHideMenu = (on: boolean) => write(HIDE_MENU_KEY, on ? '1' : '0')

export const saveShown = (shown: Shown) => write(KEY, JSON.stringify(PANELS.filter((p) => !shown[p])))

/** Speed is a column of its own, the full height of the page, when the screens it sits beside are hidden. */
export const speedColumnFor = (shown: Shown): boolean => shown.speed && !shown.screens

export interface PageGrid {
  columns: string
  rows: string
  /** One string per row, like `top pl`. */
  areas: string[]
}

/**
 * The grid of `main` (rules 1 to 9 of #46). The left column is top (the timeline and transport, with the screens
 * and Speed beside them), Clip and Cameras, minus what is hidden; the right column is Library and Output.
 * `speedColumn`: Speed is its own 60 px column (`spd`) on the far left instead of sitting in `top`.
 * `split` (#151): the left side's share of the room after the `spd` column; null is the default, left 1.58 : right 1.
 * `heights` (#257): the upper part's share of each side's height; both null is the default grid.
 */
export function gridFor(
  shown: Pick<Shown, 'clip' | 'cameras' | 'library' | 'output'>,
  speedColumn: boolean,
  split: number | null = null,
  heights: { left: number | null; right: number | null } = { left: null, right: null },
): PageGrid {
  const left = ['top', ...(shown.clip ? ['snab'] : []), ...(shown.cameras ? ['ang'] : [])]
  const right = [...(shown.library ? ['pl'] : []), ...(shown.output ? ['ut'] : [])]
  // One panel on the left, two on the right: Library takes the height and Output sits under it at its own height.
  const lopsided = left.length === 1 && right.length === 2
  const n = lopsided ? 2 : Math.max(left.length, right.length)
  // A column with fewer panels than rows: its last panel stretches down. On the right, Output stays level with the last row.
  const at = (col: string[], i: number) => (col.length === 2 && col.length < n ? col[i === n - 1 ? 1 : 0] : col[Math.min(i, col.length - 1)])
  const areas = Array.from({ length: n }, (_, i) => [...(speedColumn ? ['spd'] : []), at(left, i), ...(right.length ? [at(right, i)] : [])].join(' '))
  // Output's row is minmax(0,auto), not auto: as tall as its content while the page has room, but it may shrink below that (an auto row never does), so the Exports list scrolls inside the panel instead of running off the page (#207).
  const rows = lopsided ? '1fr minmax(0,auto)' : [...Array(n - 1).fill('auto'), '1fr'].join(' ')
  const columns = [...(speedColumn ? ['60px'] : []), ...(right.length ? (split === null ? ['1.58fr', '1fr'] : splitColumns(split)) : ['1fr'])].join(' ')
  // An upper / lower split (#257): the two sides no longer share row lines. One row, and each side is a column of its own
  // (`cl`, `cr`; replayPage.css) that divides its height itself.
  if (heights.left !== null || heights.right !== null) return { columns, rows: '1fr', areas: [[...(speedColumn ? ['spd'] : []), 'cl', ...(right.length ? ['cr'] : [])].join(' ')] }
  return { columns, rows, areas }
}

/** The grid as CSS custom properties on `main`; replayPage.css reads them above the phone width only. */
export function gridVars(g: PageGrid): Record<string, string> {
  const cols = g.columns.replace(/[\d.]+fr/g, (t) => `minmax(0,${t})`)
  return { '--rp-cols': cols, '--rp-rows': g.rows, '--rp-areas': g.areas.map((a) => `"${a}"`).join(' ') }
}

/** The stacked page on a phone (≤ 700 px): the shown panels in page order, one per row, so a hidden one leaves no empty row. */
export function phoneAreas(shown: Shown): string {
  const order: [string, boolean][] = [['top', true], ['snab', shown.clip], ['ang', shown.cameras], ['pl', shown.library], ['ut', shown.output]]
  return order.filter(([, on]) => on).map(([a]) => `"${a}"`).join(' ')
}

/** The panel a popped-out window shows (#47), from the URL's last segment: `viewer` is the Screens panel. An unknown one is null. */
export function panelFromSegment(segment: string | undefined): PanelId | null {
  if (segment === 'viewer') return 'screens'
  return (PANELS as readonly string[]).includes(segment ?? '') && segment !== 'screens' ? (segment as PanelId) : null
}

/** The URL segment of a panel: `viewer` for Screens, else its id. */
export const segmentOf = (id: PanelId): string => (id === 'screens' ? 'viewer' : id)

/** The window a panel opens in (#47), width x height in pixels. */
export const POPUP_SIZE: Record<PanelId, { width: number; height: number }> = {
  screens: { width: 960, height: 600 },
  speed: { width: 180, height: 560 },
  clip: { width: 820, height: 260 },
  cameras: { width: 960, height: 280 },
  library: { width: 560, height: 780 },
  output: { width: 560, height: 260 },
}

/** The window name of a group's panel: opening it again brings the same window back. */
export const popupName = (groupId: string, id: PanelId): string => `or-${groupId}-${id}`
