import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import { PHONE_WIDTH } from './layout'
import {
  clampSplit,
  DEFAULT_SHARE,
  handleShows,
  KEY_STEP,
  loadSplit,
  MIN_RIGHT_SIDE,
  minRight,
  percentLabel,
  saveSplit,
  shareFromDrag,
  shareFromKey,
  splitRoom,
  transportMinLeft,
} from './splitLogic'

interface Measure {
  room: number
  /** The left column's width now. */
  left: number
  minLeft: number
  /** What the Library tab row needs on the right (never under the floor). */
  minRight: number
  /** Where the gap between the columns starts, in `main`'s own px. */
  edge: number
}

/** Reads the live layout: the room to divide, the left column and what the transport row needs. Null when there is nothing to measure. */
function measure(app: HTMLElement, speedColumn: boolean): Measure | null {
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
  return { room: splitRoom(content, speedColumn), left: top.offsetWidth, minLeft, minRight: right, edge: top.offsetLeft + top.offsetWidth }
}

export interface SplitState {
  /** The left share to lay the columns out with: the saved one kept inside the minimums; null is the default split. */
  share: number | null
  /** Whether the handle shows. */
  visible: boolean
  /** Where it sits (the left px of the gap) and what it reports. */
  edge: number | null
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
}

/**
 * The split between the two sides (#151). The saved share is kept as it is; what the page shows is that share kept inside
 * the minimums of the room it has now (so a smaller window never overwrites a bigger window's split), measured again when
 * the layout changes. `deps` are what changes the layout besides the window: the panels that show, the view mode.
 */
export function useSplit(app: RefObject<HTMLElement | null>, o: { popped: boolean; shown: { library: boolean; output: boolean }; speedColumn: boolean; deps: unknown[] }): SplitState {
  const [saved, setSaved] = useState<number | null>(loadSplit)
  const [shownShare, setShownShare] = useState<number | null>(saved)
  const [edge, setEdge] = useState<number | null>(null)
  const [now, setNow] = useState(DEFAULT_SHARE)
  const [phone, setPhone] = useState(() => window.innerWidth <= PHONE_WIDTH)
  const [drag, setDrag] = useState<{ stop: 'left' | 'right' | null } | null>(null)
  const start = useRef<{ x: number; left: number; room: number; minLeft: number; minRight: number } | null>(null)
  const visible = handleShows(o.shown, o.popped, phone)
  const active = visible && saved !== null

  const update = useCallback(() => {
    setPhone(window.innerWidth <= PHONE_WIDTH)
    const el = app.current
    const m = el && !o.popped ? measure(el, o.speedColumn) : null
    setShownShare(saved !== null && m ? clampSplit(saved, m.room, m.minLeft, m.minRight).share : saved)
    if (m && m.room > 0) {
      setEdge(m.edge)
      setNow(m.left / m.room)
    }
  }, [app, o.popped, o.speedColumn, saved])

  // Measure after every layout change, and again when the page, the left column or the transport row changes size.
  useLayoutEffect(() => {
    update()
    const el = app.current
    if (!el || o.popped) return
    const ro = new ResizeObserver(update)
    for (const sel of ['main', '.a-top', '.rp-transport', '.a-pl .tabs']) {
      const n = el.querySelector(sel)
      if (n) ro.observe(n)
    }
    window.addEventListener('resize', update)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', update)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update, ...o.deps])

  const commit = (share: number | null) => {
    setSaved(share)
    saveSplit(share)
  }
  const reset = () => commit(null)
  const zoom = () => parseFloat(app.current?.style.zoom ?? '') || 1

  const props: SplitState['props'] = {
    onPointerDown: (e) => {
      if (e.button !== 0 || !app.current) return
      const m = measure(app.current, o.speedColumn)
      if (!m || !(m.room > 0)) return
      e.currentTarget.setPointerCapture?.(e.pointerId)
      start.current = { x: e.clientX, left: m.left, room: m.room, minLeft: m.minLeft, minRight: m.minRight }
      setDrag({ stop: null })
    },
    onPointerMove: (e) => {
      const s = start.current
      if (!s) return
      const c = clampSplit(shareFromDrag(s.left, e.clientX - s.x, zoom(), s.room), s.room, s.minLeft, s.minRight)
      commit(c.share)
      setDrag({ stop: c.stop })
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
        return reset()
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      e.stopPropagation()
      const m = app.current ? measure(app.current, o.speedColumn) : null
      if (!m || !(m.room > 0)) return
      const want = shareFromKey(m.left, e.key === 'ArrowLeft' ? -KEY_STEP : KEY_STEP, m.room)
      commit(clampSplit(want, m.room, m.minLeft, m.minRight).share)
    },
  }

  const shownNow = active ? (shownShare ?? saved) : null
  return { share: shownNow, visible, edge, now: shownNow ?? now, dragging: drag !== null, atStop: drag?.stop != null, label: percentLabel(shownNow ?? now), props }
}
