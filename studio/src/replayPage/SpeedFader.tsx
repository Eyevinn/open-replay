import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent } from 'react'
import type { ReplayV3Client } from '../lib/replayV3/client'
import type { Command, ReplayView } from '../lib/replayV3/types'
import { clampP, DETENTS, dragStep, MAXS, nearestStep, rampMs, s2p, stepOf } from './faderMath'
import { toast } from './overlays'
import { SPEED_PRESETS } from './shortcuts'
import { useShortcuts } from './useShortcuts'
import './speedFader.css'

export const FADER_TITLE = 'Drag to set the speed. It clicks into 0, 25, 50, 100 and 200 and lands on the nearest when you let go. Hold Shift for any speed.'
export const LIVE_FASTER_TOAST = "Live can't go faster. 200% works when you play back from the recording."
const INSET = 14

export interface SpeedFaderProps {
  client: Pick<ReplayV3Client, 'send'>
  view: ReplayView
  /** The set speed (a factor, signed after J) and how to move the cap with no ramp and no pulse. */
  speed: number
  setSpeed: (factor: number) => void
  /** The screen whose speed this is, said in words in the title (the colour alone is not enough). */
  screen?: 'pgm' | 'prv'
}

/** The real speed in percent: 100 live, 0 paused, signed otherwise; follows Strom's ramp between state messages. */
function useRealSpeed(view: ReplayView): number {
  const { live, speed, ramp } = view.motion
  const base = live === true ? 100 : (speed ?? 0) * 100
  const [now, setNow] = useState(base)
  const at = useRef(0)
  useEffect(() => {
    at.current = typeof performance !== 'undefined' ? performance.now() : 0
  }, [ramp])
  useEffect(() => {
    if (!ramp || live === true || typeof requestAnimationFrame !== 'function') return
    let id = 0
    const tick = () => {
      const left = Math.max(0, ramp.remainingMs - (performance.now() - at.current))
      const k = ramp.durationMs > 0 ? 1 - left / ramp.durationMs : 1
      setNow((ramp.from + (ramp.to - ramp.from) * Math.min(1, Math.max(0, k))) * 100)
      id = requestAnimationFrame(tick)
    }
    id = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(id)
  }, [ramp, live])
  return ramp && live !== true && typeof requestAnimationFrame === 'function' ? now : base
}

/** The readout text for a real speed in percent. */
export const readoutText = (real: number): string => `${real < 0 ? '◀ ' : ''}${Math.abs(Math.round(real))}%`

const top = (pct: number): string => `calc(${INSET}px + (100% - ${2 * INSET}px) * ${1 - pct / 100})`

/** The Speed panel's body: readout, fader and the 0% label (#5). */
export function SpeedFader({ client, view, speed, setSpeed, screen }: SpeedFaderProps) {
  const fader = useRef<HTMLDivElement>(null)
  const real = useRealSpeed(view)
  const isLive = view.motion.live === true
  const [drag, setDrag] = useState<number | null>(null) // the value under the cap while dragging
  const [pulse, setPulse] = useState(false)
  const st = useRef<{ stuck: number | null; value: number; shift: boolean } | null>(null)
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => void (pulseTimer.current && clearTimeout(pulseTimer.current)), [])

  const doPulse = () => {
    setPulse(true)
    if (pulseTimer.current) clearTimeout(pulseTimer.current)
    pulseTimer.current = setTimeout(() => setPulse(false), 220)
  }
  const send = (cmd: Command) => {
    void Promise.resolve(client.send(cmd)).catch((e: unknown) => toast(`Could not send: ${e instanceof Error ? e.message : String(e)}`))
  }
  const posOf = (e: { clientY: number }): number => {
    const el = fader.current!
    const r = el.getBoundingClientRect()
    const k = el.offsetHeight ? r.height / el.offsetHeight : 1 // the page may be scaled
    const inset = INSET * k
    const h = r.height - 2 * inset
    return h > 0 ? clampP(((r.bottom - inset - e.clientY) / h) * 100) : 0
  }
  const move = (e: RPointerEvent) => {
    const s = st.current
    if (!s) return
    s.shift = e.shiftKey
    const r = dragStep(posOf(e), s.stuck, e.shiftKey)
    if (r.pulse && r.value !== s.value) doPulse()
    s.stuck = r.stuck
    s.value = r.value
    setDrag(r.value)
  }
  const onDown = (e: RPointerEvent) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId)
    } catch {
      // not capturable: the drag still works while the pointer stays over the fader
    }
    const start = Math.round(Math.abs(speed) * 100)
    st.current = { stuck: stepOf(start), value: start, shift: e.shiftKey }
    move(e)
  }
  const onUp = (e: RPointerEvent) => {
    const s = st.current
    if (!s) return
    st.current = null
    setDrag(null)
    let value = s.value
    if (!e.shiftKey) {
      value = nearestStep(value)
      if (value !== s.value) doPulse()
    }
    release(value)
  }
  const onCancel = () => {
    if (!st.current) return
    st.current = null
    setDrag(null)
    setSpeed(Math.abs(real) / 100) // back to the real speed, no ramp
  }
  const release = (value: number) => {
    if (isLive && value >= 100) {
      setSpeed(1)
      if (value > 100) toast(LIVE_FASTER_TOAST)
      return
    }
    setSpeed(value / 100)
    const from = isLive ? 100 : real
    if (from === value) return
    send({ cmd: 'ramp', to: value / 100, duration_ms: rampMs(from, value) })
  }

  // The keys: a preset sets that speed (75 is not a stop of the fader, it is set as it is); down and up move to the next stop below or above the set speed.
  const stepSpeed = (dir: 1 | -1) => {
    const now = Math.round(Math.abs(speed) * 100)
    const next = dir > 0 ? DETENTS.find((d) => d > now) : [...DETENTS].reverse().find((d) => d < now)
    if (next !== undefined) release(next)
  }
  const presets: Record<string, () => void> = {}
  SPEED_PRESETS.forEach((p, i) => (presets[`speed.${i + 1}`] = () => release(p)))
  useShortcuts({ ...presets, speedDown: () => stepSpeed(-1), speedUp: () => stepSpeed(1) })

  const capPct = s2p(Math.min(MAXS, drag ?? Math.abs(speed) * 100))
  const capValue = drag ?? Math.round(Math.abs(speed) * 100)
  const over = Math.abs(real) > 100
  const fillPct = s2p(Math.min(MAXS, Math.abs(real)))
  const text = drag !== null ? `${drag}%` : readoutText(real)
  const fastTravel = `calc((100% - ${2 * INSET}px) * 0.2)`

  return (
    <div className="spbox">
      <b id="spdV" className={drag !== null ? 'drag' : over ? 'fastv' : undefined}>
        {text}
      </b>
      <div
        id="fader"
        ref={fader}
        title={screen ? `${screen.toUpperCase()} speed. ${FADER_TITLE}` : FADER_TITLE}
        onPointerDown={onDown}
        onPointerMove={move}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
      >
        <div className="slot">
          <div className={`fil${over ? ' over' : ''}`} id="fil" style={{ height: `${fillPct}%` }} />
        </div>
        <div id="ticks">
          <div className="fast" title="Faster than real time" style={{ top: INSET, height: fastTravel } as CSSProperties} />
          {DETENTS.filter((d) => d > 0).map((d) => (
            <div key={d} className={`tk${capValue === d ? ' on' : ''}`} data-d={d} title={`${d} %`} style={{ top: top(s2p(d)) }}>
              <span>{d}</span>
            </div>
          ))}
        </div>
        <div className={`cap${pulse ? ' pulse' : ''}`} id="cap" style={{ top: top(capPct) }} />
      </div>
      <b>0%</b>
    </div>
  )
}
