import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import { addMs, diffMs } from '../lib/replayV3/ns'
import type { ReplayView } from '../lib/replayV3/types'
import { toast } from './overlays'
import type { MarksCtl } from './useMarks'
import type { ClippingCtl } from './useClipping'
import { dragHandle, frameClock, spanWidth } from './clipsLogic'
import { useOutputSettings } from './useOutputSettings'
import { lenOf } from './viewerText'
import { barWin, clockAt, flagSides, percentOf, timeAt, WINDOW_CHOICES, type ClipWindow } from './timelineMath'
import { DEFAULT_LIVE_MARGIN_MS, positionOf, setScrubbing } from './position'
import { TimeJump } from './TimeJump'
import { loadWindow, saveWindow } from './timelinePrefs'
import './timeline.css'

export { DEFAULT_LIVE_MARGIN_MS }

export interface TimelineProps {
  client: Pick<ReplayV3Client, 'send'>
  view: ReplayView
  /** An open clip in edit mode (#7) and a playing playlist entry (#10): unset until those exist. */
  clip?: ClipWindow | null
  entry?: ClipWindow | null
  /** The group's marks (#7), drawn on the bar. */
  marks?: MarksCtl
  /** Mark In / Mark Out and the group's clips (#7), drawn as the range, the flags and the clip bars. */
  clipping?: ClippingCtl
  /** The screen whose time this is, said in words in the timeline's title (its colour alone is not enough). */
  screen?: 'pgm' | 'prv'
}

/** The timeline row: start time, the bar you scrub, end time, and the window menu. */
export function Timeline({ client, view, clip: clipProp = null, entry = null, marks, clipping, screen }: TimelineProps) {
  const [winS, setWinS] = useState(loadWindow)
  /** While dragging: the pointer's time (ms from the start), so the knob follows at once. */
  const [dragMs, setDragMs] = useState<number | null>(null)
  const bar = useRef<HTMLDivElement>(null)
  const drag = useRef<{ lastMs: number; raf: number | null } | null>(null)
  const win = useRef<[number, number]>([0, 0])
  /** While a handle is dragged (#7 edit mode): which, and its time in ms from the start. */
  const [handle, setHandle] = useState<{ h: 'in' | 'out'; ms: number } | null>(null)
  const hdrag = useRef<{ h: 'in' | 'out'; ms: number; raf: number | null } | null>(null)

  const afterMs = Number(useOutputSettings(view.grid.outputFrameNs).ns / 1_000_000n)
  const pos = positionOf(view)
  const { start, known } = pos
  const cursor = view.motion.cursor
  const cursorKey = cursor?.at.t ?? null
  // Between state messages the knob goes on at the current speed (the mockup's clock()).
  const speed = view.motion.speed ?? 0
  const running = known && cursor !== null && view.motion.live !== true && speed !== 0
  const base = useRef({ view, at: performance.now() })
  if (base.current.view !== view) base.current = { view, at: performance.now() }
  const [, setTick] = useState(0)
  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setTick((n) => n + 1), 50)
    return () => clearInterval(id)
  }, [running])
  // The live point is only reported about once a second. While the knob runs it is moved on by the clock too, so the bar's
  // window and the knob step together (else the knob slides back a little at every report).
  const edge = useRef({ ms: pos.liveMs, at: performance.now() })
  if (edge.current.ms !== pos.liveMs) edge.current = { ms: pos.liveMs, at: performance.now() }
  const liveMs = known && running ? pos.liveMs + (performance.now() - edge.current.at) : pos.liveMs
  const isLive = view.motion.live === true
  // At the live point the knob sits on it and stays there: the cursor and the live point are reported at different moments, so
  // drawing both made it jump back and forth.
  const cursorMs = isLive && known ? liveMs : running ? Math.max(0, Math.min(liveMs, pos.cursorMs + (performance.now() - base.current.at) * speed)) : pos.cursorMs
  // After a release the knob stays where it was let go until the view's cursor moves (no snap-back).
  const [hold, setHold] = useState<{ ms: number; key: string | null } | null>(null)
  useEffect(() => {
    if (hold && hold.key !== cursorKey) setHold(null)
  }, [hold, cursorKey])
  const held = hold && hold.key === cursorKey ? hold.ms : null
  const tMs = dragMs ?? held ?? cursorMs
  // The window is worked out again while a handle is dragged, so it follows the trim.
  const clip: ClipWindow | null =
    clipProp && handle
      ? handle.h === 'in'
        ? { ...clipProp, inMs: handle.ms }
        : { ...clipProp, outMs: handle.ms, endMs: handle.ms + afterMs }
      : clipProp
  const handles = clip !== null && clipping?.open != null && clipping.inT === null
  const w = barWin({ liveMs, tMs, winS, clip, entry })
  win.current = w
  const pct = known ? percentOf(tMs, w) : 0
  const off = view.motion.live === false // teal until Strom has said where it is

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
      setScrubbing(false)
    },
    [],
  )

  const downHandle = (e: RPointerEvent, h: 'in' | 'out') => {
    if (e.button !== 0 || !clip) return
    e.stopPropagation() // a press on a handle does not scrub
    bar.current?.setPointerCapture?.(e.pointerId)
    const ms = h === 'in' ? clip.inMs : clip.outMs
    hdrag.current = { h, ms, raf: null }
    setScrubbing(true)
    setHandle({ h, ms })
    send({ cmd: 'pause' })
  }
  const moveHandle = (e: RPointerEvent) => {
    const d = hdrag.current
    if (!d || !clip) return
    d.ms = Math.round(dragHandle(d.h, pointerMs(e), clip.inMs, clip.outMs))
    setHandle({ h: d.h, ms: d.ms })
    if (d.raf === null) {
      d.raf = requestAnimationFrame(() => {
        d.raf = null
        seek(d.ms, 0) // the picture shows the frame under the handle
      })
    }
  }
  const upHandle = () => {
    const d = hdrag.current
    if (!d) return
    if (d.raf !== null) cancelAnimationFrame(d.raf)
    hdrag.current = null
    setScrubbing(false)
    setHandle(null)
    if (start) clipping?.trim(d.h, addMs(start.t, d.ms)) // saved, cued again, then seek to the handle
  }

  const down = (e: RPointerEvent) => {
    if (e.button !== 0 || !known) return // only the main button scrubs; the right button does not
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const ms = pointerMs(e)
    drag.current = { lastMs: ms, raf: null }
    setScrubbing(true)
    setHold(null)
    setDragMs(ms)
    seek(ms, 0) // go there and pause in one step
  }
  const move = (e: RPointerEvent) => {
    if (hdrag.current) return moveHandle(e)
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
    if (hdrag.current) return upHandle()
    const d = drag.current
    if (!d) return
    if (d.raf !== null) cancelAnimationFrame(d.raf)
    drag.current = null
    setScrubbing(false)
    setHold({ ms: d.lastMs, key: cursorKey })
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
    <div className="rp-scrub" title={screen ? `${screen.toUpperCase()} timeline` : undefined}>
      <TimeJump
        clock={known && start ? frameClock(start.utc, tMs, view.grid.outputFrameNs ? view.grid.outputFrameNs / 1e6 : 40) : '--:--:--:--'}
        startUtc={start?.utc ?? null}
        liveMs={liveMs}
        known={known}
        jump={(ms) => {
          setHold({ ms, key: cursorKey }) // the knob stays on the jump until the cursor moves
          seek(ms, 0) // the first frame of that second, paused
        }}
      />
      <div className="rp-barcol">
      <span id="barL">{known && start ? clockAt(start.utc, w[0]) : '--:--:--'}</span>
      <div id="bar" className={`rp-bar${off ? ' off' : ''}`} ref={bar} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div className="track" />
        <div className="fill" style={{ width: `${pct}%` }} />
        {known && start && clipping && !clip && !entry
          ? clipping.clips.flatMap((c) => {
              const a = diffMs(c.inT, start.t)
              const b = diffMs(c.outT, start.t)
              if (b <= w[0] || a >= w[1]) return [] // not in the window
              const left = percentOf(a, w)
              return [
                <div
                  key={c.id}
                  className="cb"
                  data-cid={c.id}
                  style={{ left: `${left.toFixed(3)}%`, width: spanWidth(left, percentOf(b, w)) }}
                  title={`${c.name} · ${clockAt(start.utc, a)} · ${lenOf((b - a) / 1000)}`}
                  onPointerDown={(e) => {
                    e.stopPropagation() // a press on a clip bar does not scrub
                    if (e.button === 0) clipping.openClip(c) // #7 part C opens it in edit mode
                  }}
                />,
              ]
            })
          : null}
        {known && start && handles && clip
          ? (() => {
              const frameMs = view.grid.outputFrameNs ? view.grid.outputFrameNs / 1e6 : 40
              const a = percentOf(clip.inMs, w)
              const e = percentOf(clip.outMs, w)
              const side = flagSides(a, e)
              return [
                <div key="rng" className="rng" style={{ left: `${a.toFixed(3)}%`, width: spanWidth(a, e) }} />,
                <div key="in" className={`io in drag${side.in === 'left' ? ' left' : ''}`} data-h="in" style={{ left: `${a.toFixed(3)}%` }} title={`In ${frameClock(start.utc, clip.inMs, frameMs)} · drag to trim`} onPointerDown={(ev) => downHandle(ev, 'in')}>
                  IN
                </div>,
                <div key="out" className={`io out drag${side.out === 'right' ? ' right' : ''}`} data-h="out" style={{ left: `${e.toFixed(3)}%` }} title={`Out ${frameClock(start.utc, clip.outMs, frameMs)} · drag to trim`} onPointerDown={(ev) => downHandle(ev, 'out')}>
                  OUT
                </div>,
              ]
            })()
          : null}
        {known && start && clipping && clipping.inT !== null
          ? (() => {
              const inMs = diffMs(clipping.inT, start.t)
              const outMs = clipping.outT !== null ? diffMs(clipping.outT, start.t) : null
              const frameMs = view.grid.outputFrameNs ? view.grid.outputFrameNs / 1e6 : 40
              const a = percentOf(inMs, w)
              const e = outMs !== null ? percentOf(outMs, w) : percentOf(tMs, w)
              const side = flagSides(a, e)
              return [
                <div key="rng" className="rng" style={{ left: `${Math.min(a, e).toFixed(3)}%`, width: spanWidth(Math.min(a, e), Math.max(a, e)) }} />,
                <div key="in" className={`io in${side.in === 'left' ? ' left' : ''}`} data-h="in" style={{ left: `${a.toFixed(3)}%` }} title={`In ${frameClock(start.utc, inMs, frameMs)}`}>
                  IN
                </div>,
                ...(outMs !== null
                  ? [
                      <div key="out" className={`io out${side.out === 'right' ? ' right' : ''}`} data-h="out" style={{ left: `${e.toFixed(3)}%` }} title={`Out ${frameClock(start.utc, outMs, frameMs)}`}>
                        OUT
                      </div>,
                    ]
                  : []),
              ]
            })()
          : null}
        {known && start && marks
          ? marks.marks.flatMap((m) => {
              const ms = diffMs(m.t, start.t)
              if (ms < w[0] || ms > w[1]) return [] // outside the window: kept, not drawn
              return [
                <div
                  key={m.id}
                  className="mk"
                  data-mk={m.id}
                  style={{ left: `${percentOf(ms, w).toFixed(3)}%` }}
                  title={`Mark ${m.n} · ${clockAt(start.utc, ms)}`}
                  onPointerDown={(e) => {
                    e.stopPropagation() // a press on a mark does not scrub
                    if (e.button === 0) marks.goto(m)
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    marks.remove(m.id)
                  }}
                >
                  <b>{m.n}</b>
                  <i />
                </div>,
              ]
            })
          : null}
        <div className="head" style={{ left: `${pct}%` }} />
      </div>
      </div>
      <span id="barR">{known && start ? clockAt(start.utc, w[1]) : '--:--:--'}</span>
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
