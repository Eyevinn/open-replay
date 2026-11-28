import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { addMs, diffMs } from '../lib/replayV3/ns'
import type { ReplayView } from '../lib/replayV3/types'
import { toast } from './overlays'
import { barWin, clockAt, percentOf, timeAt, WINDOW_CHOICES, type ClipWindow } from './timelineMath'
import { loadWindow, saveWindow } from './timelinePrefs'
import './timeline.css'

/** The live margin when the backend has not reported one (Strom's default, 1500 ms). */
export const DEFAULT_LIVE_MARGIN_MS = 1500

export interface TimelineProps {
  client: Pick<ReplayV3Client, 'send'>
  view: ReplayView
  /** An open clip in edit mode (#7) and a playing playlist entry (#10): unset until those exist. */
  clip?: ClipWindow | null
  entry?: ClipWindow | null
}

/** The timeline row: start time, the bar you scrub, end time, and the window menu. */
export function Timeline({ client, view, clip = null, entry = null }: TimelineProps) {
  const [winS, setWinS] = useState(loadWindow)
  /** While dragging: the pointer's time (ms from the start), so the knob follows at once. */
  const [dragMs, setDragMs] = useState<number | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const drag = useRef<{ lastMs: number; raf: number | null } | null>(null)
  const win = useRef<[number, number]>([0, 0])

  const start = view.range.start
  const edge = view.range.liveEdge ?? view.range.liveEdgeEstimate
  const cursor = view.motion.cursor
  const known = start !== null && edge !== null
  const liveMs = known ? Math.max(0, diffMs(edge.t, start.t) - (view.liveMargin.ms ?? DEFAULT_LIVE_MARGIN_MS)) : 0
  const cursorMs = known && cursor ? diffMs(cursor.at.t, start.t) : liveMs
  const tMs = dragMs ?? cursorMs
  const w = barWin({ liveMs, tMs, winS, clip, entry })
  win.current = w
  const pct = known ? percentOf(tMs, w) : 0
  const off = view.motion.live !== true

  const send = (cmd: Parameters<ReplayV3Client['send']>[0]) => {
    void Promise.resolve(client.send(cmd)).catch((e: unknown) => toast(`Could not move: ${e instanceof Error ? e.message : String(e)}`))
  }
  const seek = (ms: number, speed?: number) => {
    if (!start) return
    const to = { t: addMs(start.t, ms) }
    send(speed === undefined ? { cmd: 'seek', to } : { cmd: 'seek', to, speed })
  }
  const pointerMs = (e: RPointerEvent) => {
    const r = bar.current!.getBoundingClientRect()
    return timeAt(e.clientX, r.left, r.width, win.current)
  }

  useEffect(
    () => () => {
      if (drag.current?.raf != null) cancelAnimationFrame(drag.current.raf)
    },
    [],
  )

  const down = (e: RPointerEvent) => {
    if (e.button !== 0 || !known) return // only the main button scrubs; the right button does not
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const ms = pointerMs(e)
    drag.current = { lastMs: ms, raf: null }
    setDragMs(ms)
    seek(ms, 0) // go there and pause in one step
  }
  const move = (e: RPointerEvent) => {
    const d = drag.current
    if (!d) return
    d.lastMs = pointerMs(e)
    setDragMs(d.lastMs)
    if (d.raf === null) {
      d.raf = requestAnimationFrame(() => {
        d.raf = null
        seek(d.lastMs) // at most one seek per animation frame
      })
    }
  }
  const up = () => {
    const d = drag.current
    if (!d) return
    if (d.raf !== null) cancelAnimationFrame(d.raf)
    drag.current = null
    setDragMs(null)
    seek(d.lastMs) // the last position always goes
  }

  const pick = (v: string, el: HTMLSelectElement) => {
    const s = Number(v)
    setWinS(s)
    saveWindow(s)
    el.blur() // focus leaves the menu, so the page keys work at once
  }

  return (
    <div className="rp-scrub">
      <span id="barL">{known ? clockAt(start.utc, w[0]) : '--:--:--'}</span>
      <div id="bar" className={`rp-bar${off ? ' off' : ''}`} ref={bar} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="track" />
        <div className="fill" style={{ width: `${pct}%` }} />
        {/* #7: clip bars, In/Out range and flags, marks go here, under the knob */}
        <div className="head" style={{ left: `${pct}%` }} />
      </div>
      <span id="barR">{known ? clockAt(start.utc, w[1]) : '--:--:--'}</span>
      <select id="winSel" aria-label="Timeline window" title="How much time the timeline shows" value={winS} onChange={(e) => pick(e.target.value, e.target)}>
        {WINDOW_CHOICES.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </div>
  )
}
