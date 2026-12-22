import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { naturalHeight, PANEL_GAP, PHONE_WIDTH, shownScreen, shownTiles, upperHeight } from './layout'
import {
  clampSplit,
  DEFAULT_SHARE,
  handleShows,
  isHeld,
  KEY_STEP,
  loadSplit,
  MIN_LIST,
  MIN_RIGHT_SIDE,
  minCameraRow,
  minRight,
  minUpper,
  percentLabel,
  rowHandleShows,
  saveSplit,
  shareFromDrag,
  shareFromKey,
  SPLIT_KEYS,
  splitRoom,
  transportMinLeft,
} from './splitLogic'

/** Which split: between the two sides (#151), or between the upper and the lower part of one side (#257). */
export type SplitSide = keyof typeof SPLIT_KEYS

interface Measure {
  room: number
  /** The first part now: the left column's width, or the upper part's height. */
  first: number
  minFirst: number
  minSecond: number
  /** Where the gap starts, in `main`'s own px. */
  edge: number
  /** Where an upper / lower handle sits across. */
  span?: { left: number; width: number }
}

const px = (v: string) => parseFloat(v) || 0
const chrome = (el: HTMLElement) => {
  const css = getComputedStyle(el)
  return px(css.paddingTop) + px(css.paddingBottom) + px(css.borderTopWidth) + px(css.borderBottomWidth)
}
const outer = (el: HTMLElement) => {
  const css = getComputedStyle(el)
  return ['absolute', 'fixed'].includes(css.position) ? 0 : el.offsetHeight + px(css.marginTop) + px(css.marginBottom)
}

/** What the Library cannot go under: the tab row and every other row that does not scroll (the button rows), and a little of the list. */
function libraryMin(panel: HTMLElement): number {
  const rows = (el: Element): number =>
    (Array.from(el.children) as HTMLElement[]).reduce((sum, c) => sum + (c.classList.contains('list') ? 0 : c.classList.contains('sidebody') ? rows(c) : outer(c)), 0)
  const side = panel.querySelector('.side')
  const boxes = [side, side?.querySelector<HTMLElement>('.sidebody')].reduce((sum, el) => sum + (el ? chrome(el as HTMLElement) : 0), 0)
  return Math.ceil(chrome(panel) + boxes + (side ? rows(side) : 0) + MIN_LIST)
}

/** What the Cameras panel cannot go under: one row of tiles. */
function camerasMin(panel: HTMLElement): number {
  const tiles = shownTiles(panel)
  const strip = tiles?.querySelector<HTMLElement>('.strip')
  const tile = tiles?.querySelector<HTMLElement>('.ang')?.offsetHeight ?? 0
  return Math.ceil(chrome(panel) + minCameraRow(strip ? { height: strip.offsetHeight, tile } : null, tile))
}

/**
 * The height the meters beside the screens need for their own content. Stretched, they are as tall as the screens, so they
 * are let go of the stretch for the measure.
 */
function metersMin(viewer: HTMLElement): number {
  return Math.max(
    0,
    ...Array.from(viewer.querySelectorAll<HTMLElement>('.rp-mtr'), (m) => {
      const before = m.style.alignSelf
      m.style.alignSelf = 'flex-start'
      const h = m.offsetHeight
      m.style.alignSelf = before
      return h
    }),
  )
}

/** Reads the live layout for an upper / lower split. Null when there is nothing to measure. */
function measureRows(app: HTMLElement, side: 'left' | 'right'): Measure | null {
  const main = app.querySelector<HTMLElement>('main')
  const lower = main?.querySelector<HTMLElement>(side === 'left' ? '.a-ang' : '.a-ut')
  const upper = main?.querySelector<HTMLElement>(side === 'left' ? '.a-top' : '.a-pl')
  if (!main || !lower || !upper) return null
  const css = getComputedStyle(main)
  const room = main.clientHeight - px(css.paddingTop) - px(css.paddingBottom) - PANEL_GAP
  const edge = lower.offsetTop - PANEL_GAP
  const at = { room, first: edge - px(css.paddingTop), edge, span: { left: upper.offsetLeft, width: upper.offsetWidth } }
  if (side === 'right') {
    const head = lower.querySelector<HTMLElement>('.phead')
    return { ...at, minFirst: libraryMin(upper), minSecond: Math.ceil(chrome(lower) + (head ? outer(head) : 0)) }
  }
  const viewer = app.querySelector<HTMLElement>('#viewer')
  const pgm = shownScreen(app, '#vid')
  const prv = shownScreen(app, '#vid2')
  const picture = pgm ?? prv
  const both = pgm !== null && prv !== null
  // With one screen it can shrink to what the fit allows (layout.ts: 460 wide, or the viewer less the meter box). In Both
  // the two shrink until the meters beside them would set the height: smaller screens would free no more of it (#280).
  const smallest = !viewer ? 0 : both ? metersMin(viewer) : (Math.max(0, Math.min(460, viewer.clientWidth - 96)) * 9) / 16
  const height = upperHeight(app)
  return { ...at, minFirst: minUpper(height, picture ? picture.offsetHeight : 0, smallest), minSecond: camerasMin(lower) }
}

/** Reads the live layout: the room to divide, the left column and what the transport row needs. Null when there is nothing to measure. */
function measureColumns(app: HTMLElement, speedColumn: boolean): Measure | null {
  const main = app.querySelector<HTMLElement>('main')
  const top = app.querySelector<HTMLElement>('.a-top')
  if (!main || !top) return null
  const css = getComputedStyle(main)
  const content = main.clientWidth - (parseFloat(css.paddingLeft) || 0) - (parseFloat(css.paddingRight) || 0)
  const row = top.querySelector<HTMLElement>('.rp-transport')
  let minLeft = 0
  if (row) {
    const widths = Array.from(row.children).map((c) => (c as HTMLElement).offsetWidth)
    minLeft = transportMinLeft(widths, parseFloat(getComputedStyle(row).columnGap) || 6, top.offsetWidth - row.clientWidth)
  }
  // The right side: the Library tab row's tabs and gaps plus the column's padding around the row. Without the row (Library
  // hidden) the floor applies.
  let right = MIN_RIGHT_SIDE
  const panel = app.querySelector<HTMLElement>('.a-pl')
  const tabs = panel?.querySelector<HTMLElement>('.tabs')
  if (panel && tabs) {
    const widths = Array.from(tabs.children).map((c) => (c as HTMLElement).offsetWidth)
    right = minRight(widths, parseFloat(getComputedStyle(tabs).columnGap) || 6, panel.offsetWidth - tabs.clientWidth)
  }
  return { room: splitRoom(content, speedColumn), first: top.offsetWidth, minFirst: minLeft, minSecond: right, edge: top.offsetLeft + top.offsetWidth }
}

export interface SplitState {
  side: SplitSide
  /** The first part's share (left, or upper) to lay out with: the saved one kept inside the minimums; null is the default. */
  share: number | null
  /** Whether the handle shows. */
  visible: boolean
  /** Where it sits (the start of the gap) and what it reports. */
  edge: number | null
  /** Where an upper / lower handle sits across. */
  span: { left: number; width: number } | undefined
  now: number
  dragging: boolean
  atStop: boolean
  label: string
  props: {
    onPointerDown: (e: PointerEvent<HTMLElement>) => void
    onPointerMove: (e: PointerEvent<HTMLElement>) => void
    onPointerUp: (e: PointerEvent<HTMLElement>) => void
    onPointerCancel: (e: PointerEvent<HTMLElement>) => void
    onDoubleClick: () => void
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void
  }
  /** Saves where the split is now, unless it has a position already: it then stays while the other side is dragged. */
  hold: () => void
  /** Forgets a position that was only held. */
  release: () => void
}

/**
 * A split of the page (#151, #257). The saved share is kept as it is; what the page shows is that share kept inside the
 * minimums of the room it has now (so a smaller window never overwrites a bigger window's split), measured again when the
 * layout changes. `deps` are what changes the layout besides the window: the panels that show, the view mode. `other` is
 * the split that must stay where it is while this one is dragged.
 */
export function useSplit(
  app: RefObject<HTMLElement | null>,
  o: { side?: SplitSide; popped: boolean; shown: { cameras?: boolean; library: boolean; output: boolean }; speedColumn?: boolean; deps: unknown[]; other?: Pick<SplitState, 'hold' | 'release'> },
): SplitState {
  const side = o.side ?? 'columns'
  const key = SPLIT_KEYS[side]
  const rows = side !== 'columns'
  const [saved, setSaved] = useState<number | null>(() => loadSplit(key))
  const [shownShare, setShownShare] = useState<number | null>(saved)
  const [edge, setEdge] = useState<number | null>(null)
  const [span, setSpan] = useState<Measure['span']>(undefined)
  const [now, setNow] = useState(DEFAULT_SHARE)
  const [phone, setPhone] = useState(() => window.innerWidth <= PHONE_WIDTH)
  const [drag, setDrag] = useState<{ stop: 'left' | 'right' | null } | null>(null)
  const start = useRef<{ at: number; m: Measure } | null>(null)
  // Focused by a press, so without the highlight: the first key brings it back.
  const quiet = useRef(false)
  const showFocus = (el: HTMLElement) => {
    if (!quiet.current) return
    quiet.current = false
    el.blur()
    el.focus({ preventScroll: true, focusVisible: true } as FocusOptions)
  }
  // An upper / lower split also needs a height to divide: until the page has been measured there is none.
  const [measured, setMeasured] = useState(false)
  const allowed = side === 'columns' ? handleShows(o.shown, o.popped, phone) : rowHandleShows(side, { cameras: o.shown.cameras ?? true, library: o.shown.library, output: o.shown.output }, o.popped, phone)
  const visible = allowed && (!rows || measured)

  const measure = () => (!app.current ? null : side === 'columns' ? measureColumns(app.current, o.speedColumn ?? false) : measureRows(app.current, side))
  /** The share shown for a wanted one; null when the page is too low for both parts' minimums (the default layout then stays). */
  const fit = (want: number, m: Measure) => (rows && m.minFirst + m.minSecond > m.room ? null : clampSplit(want, m.room, m.minFirst, m.minSecond))

  const update = useCallback(() => {
    setPhone(window.innerWidth <= PHONE_WIDTH)
    const m = o.popped ? null : measure()
    const ok = m !== null && m.room > 0
    setMeasured(ok)
    setShownShare(saved !== null && m ? (fit(saved, m)?.share ?? null) : saved)
    if (ok) {
      setEdge(m.edge)
      setSpan((s) => (s?.left === m.span?.left && s?.width === m.span?.width ? s : m.span))
      setNow(m.first / m.room)
    }
  }, [app, o.popped, o.speedColumn, saved]) // eslint-disable-line react-hooks/exhaustive-deps

  // Measure after every layout change, and again when the page or one of the parts measured changes size.
  useLayoutEffect(() => {
    update()
    const el = app.current
    if (!el || o.popped) return
    const ro = new ResizeObserver(update)
    const watched = rows ? ['main', '#prog', '#lastC', '.a-snab', '.a-ang', '.a-pl', '.a-ut'] : ['main', '.a-top', '.rp-transport', '.a-pl .tabs']
    for (const sel of watched) {
      const n = el.querySelector(sel)
      if (n) ro.observe(n)
    }
    // Another tab in the Library has other rows that do not scroll: its minimum changes while its size does not.
    const mo = new MutationObserver(update)
    const library = side === 'right' ? el.querySelector('.a-pl') : null
    if (library) mo.observe(library, { childList: true, subtree: true })
    window.addEventListener('resize', update)
    return () => {
      mo.disconnect()
      ro.disconnect()
      window.removeEventListener('resize', update)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update, ...o.deps])

  const commit = (share: number | null, held = false) => {
    setSaved(share)
    setShownShare(share)
    saveSplit(share, key, held)
  }
  const reset = () => {
    commit(null)
    o.other?.release()
  }
  /** A share the operator asks for: kept inside the minimums. */
  const move = (want: number, m: Measure) => {
    const c = fit(want, m)
    if (!c) return null
    o.other?.hold()
    commit(c.share)
    return c
  }
  const zoom = () => parseFloat(app.current?.style.zoom ?? '') || 1
  const point = (e: PointerEvent) => (rows ? e.clientY : e.clientX)
  const [less, more] = rows ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']

  const props: SplitState['props'] = {
    onPointerDown: (e) => {
      if (e.button !== 0) return
      const m = measure()
      if (!m || !(m.room > 0)) return
      // No text selection or native drag from the press: the browser would cancel the pointer half way. That also stops the focus, so take it here.
      e.preventDefault()
      // `focusVisible: false`: a script's focus after a prevented press would otherwise leave the handle highlighted. Keys still show it.
      e.currentTarget.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
      quiet.current = true
      e.currentTarget.setPointerCapture?.(e.pointerId)
      start.current = { at: point(e), m }
      setDrag({ stop: null })
    },
    onPointerMove: (e) => {
      const s = start.current
      if (!s) return
      const c = move(shareFromDrag(s.m.first, point(e) - s.at, zoom(), s.m.room), s.m)
      if (c) setDrag({ stop: c.stop })
    },
    onPointerUp: () => {
      start.current = null
      setDrag(null)
    },
    onPointerCancel: () => {
      start.current = null
      setDrag(null)
    },
    onDoubleClick: reset,
    onKeyDown: (e) => {
      if (e.key === 'Home') {
        e.preventDefault()
        e.stopPropagation()
        showFocus(e.currentTarget)
        return reset()
      }
      if (e.key !== less && e.key !== more) return
      e.preventDefault()
      e.stopPropagation()
      showFocus(e.currentTarget)
      const m = measure()
      if (!m || !(m.room > 0)) return
      move(shareFromKey(m.first, e.key === less ? -KEY_STEP : KEY_STEP, m.room), m)
    },
  }

  const hold = () => {
    if (!visible || saved !== null) return
    const m = measure()
    if (m && m.room > 0 && m.first > 0 && m.first < m.room) commit(m.first / m.room, true)
  }
  const release = () => {
    if (isHeld(key)) commit(null)
  }

  const shownNow = visible && saved !== null ? shownShare : null
  return { side, share: shownNow, visible, edge, span, now: shownNow ?? now, dragging: drag !== null, atStop: drag?.stop != null, label: percentLabel(shownNow ?? now), props, hold, release }
}
