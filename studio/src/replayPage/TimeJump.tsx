import { useState } from 'react'
import { jumpTarget, maskParts, onlyDigits } from './timeJumpLogic'

export interface TimeJumpProps {
  /** The playhead as HH:MM:SS:FF, shown at rest. */
  clock: string
  /** The recording's start as UTC text, and the live point in ms from it; unknown until the range is. */
  startUtc: string | null
  liveMs: number
  known: boolean
  /** Move the playhead here (ms from the start) and pause. */
  jump: (ms: number) => void
}

/** The playhead time at the start of the scrub row: click it and type a time (hours and minutes, or with seconds), Enter jumps. */
export function TimeJump({ clock, startUtc, liveMs, known, jump }: TimeJumpProps) {
  const [digits, setDigits] = useState('')
  const [editing, setEditing] = useState(false)
  const [bad, setBad] = useState(false)

  const leave = () => {
    setEditing(false)
    setDigits('')
    setBad(false)
  }
  const enter = (el: HTMLInputElement) => {
    if (digits === '') return el.blur() // like Esc: blur runs leave() and frees the page keys
    const ms = known ? jumpTarget(digits, startUtc, liveMs) : null
    if (ms === null) return setBad(true) // stays in edit mode so the time can be corrected
    jump(ms)
    leave()
    el.blur() // focus leaves the field, so the page keys work at once
  }
  const { typed, rest } = maskParts(digits)

  return (
    <span className={`tj${editing ? ' editing' : ''}${bad ? ' bad' : ''}`}>
      <span className="tj-text" aria-hidden="true">
        {editing ? (
          <>
            <span className="typed">{typed}</span>
            <span className="rest">{rest}</span>
          </>
        ) : (
          clock
        )}
      </span>
      <input
        id="barT"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label="Playhead time. Type a time to jump there"
        title="Playhead time. Click and type hours and minutes (1135 is 11:35), Enter to jump"
        value={editing ? digits : ''}
        placeholder={clock}
        disabled={!known}
        onFocus={() => setEditing(true)}
        onBlur={leave}
        onChange={(e) => {
          setDigits(onlyDigits(e.target.value))
          setBad(false)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            enter(e.currentTarget)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
      />
      {bad ? (
        <span className="tj-err" role="alert">
          Not recorded
        </span>
      ) : null}
    </span>
  )
}
