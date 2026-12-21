// The Marks tab (#64, a trial): the group's marks, newest first. Self-contained so it can be taken out: this file,
// marksTab.css, the `marks` tab in SidePanel (ClipsTab.tsx) and the Marks switch (panelsLogic.ts, PanelStrip.tsx).
import { useEffect, useMemo, useState } from 'react'
import { RpIcon } from './overlays'
import { markLabel, type NumberedMark } from './marksLogic'
import { MarkName } from './MarkName'
import type { MarksCtl } from './useMarks'
import { UndoBar, useUndoOffer } from './useUndo'
import './marksTab.css'

/** HH:MM:SS (UTC, like the timecode on the video) of an epoch-ms time; `--:--:--` when unknown. */
export function clockOf(at: number | undefined): string {
  const d = new Date(at ?? NaN)
  if (Number.isNaN(d.getTime())) return '--:--:--'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`
}

/** Newest first: the highest number first. A copy. */
export const newestFirst = (marks: readonly NumberedMark[]): NumberedMark[] => [...marks].sort((a, b) => b.n - a.n)

/**
 * `marks` is the active screen's, the same object `[` and `]` use; `screen` says which one. A row reads the mark's name, else `Mark <n>`; double-click the name to rename it.
 * Clear (#223, was #206 in the transport) takes the screen's marks at once and a bar offers Undo for 5 s (ADR-0016); the offer stays with that screen.
 */
export function MarksTab({ marks, screen }: { marks: Pick<MarksCtl, 'marks' | 'goto' | 'remove' | 'clear'>; screen?: 'pgm' | 'prv' }) {
  const [editing, setEditing] = useState<string | null>(null)
  const rows = useMemo(() => newestFirst(marks.marks), [marks.marks])
  const [cleared, setCleared] = useUndoOffer<{ screen?: 'pgm' | 'prv'; count: number; undo: () => void }>()
  useEffect(() => setCleared((c) => (c && c.screen !== screen ? null : c)), [screen, setCleared])
  const clearMarks = () => {
    const count = marks.marks.length
    const undo = marks.clear()
    if (undo) setCleared({ screen, count, undo })
  }
  // Outside the empty-state return: after Clear the list is empty and the bar has to stay.
  const bar = cleared && <UndoBar text={`${cleared.count === 1 ? '1 mark' : `${cleared.count} marks`} cleared`} onUndo={() => (cleared.undo(), setCleared(null))} />
  if (rows.length === 0)
    return (
      <>
        <div className="empty">No marks yet. Press M or ◆ to drop one at the playhead.</div>
        {bar}
      </>
    )
  return (
    <>
      <div className="mhead">
        <span>#</span>
        <span />
        <span>Mark</span>
        <span className="tm">Time</span>
        <button type="button" className="mclear" title="Clear all marks" onClick={clearMarks}>
          Clear
        </button>
      </div>
      <div className="list mlist">
        {rows.map((m) => (
          <div key={m.id} className="mrow" data-mark={m.id} onClick={() => marks.goto(m)}>
            <span className="num">{m.n}</span>
            <span className="dia" aria-hidden="true">◆</span>
            <MarkName mark={m} editing={editing === m.id} onEdit={() => setEditing(m.id)} onDone={() => setEditing(null)} />
            <span className="tm">{clockOf(m.at)}</span>
            <button
              type="button"
              className="more"
              data-a="del"
              title="Delete mark"
              aria-label={`Delete ${markLabel(m)}`}
              onClick={(e) => {
                e.stopPropagation()
                marks.remove(m.id)
              }}
            >
              <RpIcon name="bin" />
            </button>
          </div>
        ))}
      </div>
      {bar}
    </>
  )
}
