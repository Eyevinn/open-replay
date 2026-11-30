// The Marks tab (#64, a trial): the group's marks, newest first. Self-contained so it can be taken out: this file,
// marksTab.css, the `marks` tab in SidePanel (ClipsTab.tsx) and the Marks switch (panelsLogic.ts, PanelStrip.tsx).
import { useMemo } from 'react'
import { RpIcon } from './overlays'
import type { NumberedMark } from './marksLogic'
import type { MarksCtl } from './useMarks'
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

/** `marks` is the active screen's, the same object `[` and `]` use. A mark has no name (ADR-0004), so every row reads `Mark <n>`. */
export function MarksTab({ marks }: { marks: Pick<MarksCtl, 'marks' | 'goto' | 'remove'> }) {
  const rows = useMemo(() => newestFirst(marks.marks), [marks.marks])
  if (rows.length === 0) return <div className="empty">No marks yet. Press M or ◆ to drop one at the playhead.</div>
  return (
    <>
      <div className="mhead">
        <span>#</span>
        <span />
        <span>Mark</span>
        <span className="tm">Time</span>
        <span />
      </div>
      <div className="list mlist">
        {rows.map((m) => (
          <div key={m.id} className="mrow" data-mark={m.id} onClick={() => marks.goto(m)}>
            <span className="num">{m.n}</span>
            <span className="dia" aria-hidden="true">◆</span>
            <span className="nm">Mark {m.n}</span>
            <span className="tm">{clockOf(m.at)}</span>
            <button
              type="button"
              className="more"
              data-a="del"
              title="Delete mark"
              aria-label={`Delete Mark ${m.n}`}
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
    </>
  )
}
