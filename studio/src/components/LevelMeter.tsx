import { useEffect, useRef, useState } from 'react'
import { dbToRatio, DB_MAX, DB_MIN, loudest, nextHold, readoutOf, zoneOf } from '../lib/meters/levels'
import './levelMeter.css'

export interface LevelMeterProps {
  /** What the meter measures, for a screen reader: "PGM level". */
  label: string
  /** Peak per channel in dB; null or empty draws an empty meter. */
  peak: readonly number[] | null | undefined
  /** Vertical bars side by side (the program meters), or one thin horizontal bar (a camera tile). */
  orientation?: 'vertical' | 'horizontal'
  /** Show the loudest peak as a number. */
  readout?: boolean
  /** The audio is not playing (not 1x forward): dimmed. */
  muted?: boolean
  /** Muted in the headphones (#272): the bar keeps moving, barely visible. */
  off?: boolean
  className?: string
  /** Shown on hover. */
  title?: string
}

/** The hold line of each channel: the highest peak lately, falling slowly once the bar has dropped. */
function useHold(peak: readonly number[] | null | undefined): number[] {
  const [hold, setHold] = useState<number[]>([])
  const at = useRef(0)
  const key = peak ? peak.join(',') : ''
  useEffect(() => {
    const now = performance.now()
    const dt = at.current ? now - at.current : 0
    at.current = now
    setHold((prev) => (peak && peak.length > 0 ? peak.map((p, i) => nextHold(prev[i] ?? DB_MIN, p, dt)) : []))
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return hold
}

/**
 * A level meter in Open Live's look: -60 to 0 dB, green to -18, amber to -6 and red above, the bar easing over 80 ms, a hold line
 * on the highest recent peak and, when asked, the loudest peak as a number. It is a `meter` for assistive technology.
 */
export function LevelMeter({ label, peak, orientation = 'vertical', readout = false, muted = false, off = false, className, title }: LevelMeterProps) {
  const hold = useHold(peak)
  const channels = peak && peak.length > 0 ? peak : null
  const top = loudest(channels)
  const shown = top === null ? DB_MIN : Math.max(DB_MIN, Math.min(DB_MAX, top))
  const horizontal = orientation === 'horizontal'
  const bars = channels ?? [DB_MIN]
  return (
    <div
      className={`lvl ${horizontal ? 'h' : 'v'}${muted ? ' muted' : ''}${off ? ' off' : ''}${className ? ` ${className}` : ''}`}
      role="meter"
      title={title}
      aria-label={label}
      aria-valuemin={DB_MIN}
      aria-valuemax={DB_MAX}
      aria-valuenow={Math.round(shown * 10) / 10}
      aria-valuetext={top === null || zoneOf(top) === 'silent' ? 'silent' : `${top.toFixed(1)} dB`}
      data-zone={zoneOf(top)}
    >
      <div className="lvl-bars">
        {bars.map((db, i) => {
          const holdRatio = dbToRatio(hold[i] ?? db)
          return (
            <div className="lvl-ch" key={i} data-testid="lvl-ch">
              <div className="lvl-cover" style={horizontal ? { width: `${(1 - dbToRatio(db)) * 100}%` } : { height: `${(1 - dbToRatio(db)) * 100}%` }} />
              {channels && <div className={`lvl-hold ${holdRatio > 0.9 ? 'red' : holdRatio > 0.7 ? 'amber' : ''}`} style={horizontal ? { left: `${holdRatio * 100}%` } : { bottom: `${holdRatio * 100}%` }} />}
            </div>
          )
        })}
      </div>
      {readout && (
        <span className="lvl-read" data-zone={zoneOf(top)} aria-hidden="true">
          {readoutOf(top)}
        </span>
      )}
    </div>
  )
}
