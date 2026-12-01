// Marks on the replay page (#7): numbering, the duplicate rule and previous / next. Pure: times are nanosecond
// strings on the group's axis, compared with BigInt, never as JSON numbers.
import type { Ns } from '../lib/replayV3/types'

/** A mark within this long of another is the same mark (a second M, 0.5 s). */
export const SAME_MARK_MS = 500
/** Previous and next skip marks this close to the playhead (0.3 s). */
export const STEP_MARK_MS = 300

const MS = 1_000_000n

export interface NumberedMark {
  id: string
  /** 1 is the earliest mark of the group. */
  n: number
  t: Ns
  /** Wall-clock time in epoch ms, when the mark carries it (the Marks tab shows it). */
  at?: number
  /** The mark's own name, when it has one; the tab shows `Mark <n>` otherwise. */
  name?: string
}

const byT = (a: { t: Ns }, b: { t: Ns }) => (BigInt(a.t) < BigInt(b.t) ? -1 : BigInt(a.t) > BigInt(b.t) ? 1 : 0)

/** What a mark's row shows: its name, else `Mark <n>`. */
export const markLabel = (m: { n: number; name?: string }) => m.name || `Mark ${m.n}`

/** The longest mark name (ADR-0004). */
export const MARK_NAME_MAX = 80

/** The group's marks in time order, numbered from 1. */
export function numberMarks(marks: { id: string; t: Ns; at?: number; name?: string }[]): NumberedMark[] {
  return [...marks].sort(byT).map((m, i) => ({ id: m.id, n: i + 1, t: m.t, at: m.at, ...(m.name ? { name: m.name } : {}) }))
}

/** True when a mark lies within `SAME_MARK_MS` of `t`. */
export function hasMarkNear(marks: { t: Ns }[], t: Ns): boolean {
  const limit = BigInt(SAME_MARK_MS) * MS
  const at = BigInt(t)
  return marks.some((m) => {
    const d = BigInt(m.t) - at
    return (d < 0n ? -d : d) <= limit
  })
}

/** The number a mark at `t` gets once it is among `marks`. */
export const numberAt = (marks: { t: Ns }[], t: Ns): number => marks.filter((m) => BigInt(m.t) < BigInt(t)).length + 1

/** The latest mark more than 0.3 s before `t` (dir -1), or the first more than 0.3 s after it (dir 1). */
export function stepTarget(marks: NumberedMark[], t: Ns, dir: 1 | -1): NumberedMark | null {
  const gap = BigInt(STEP_MARK_MS) * MS
  const at = BigInt(t)
  const sorted = [...marks].sort(byT)
  return dir < 0 ? ([...sorted].reverse().find((m) => BigInt(m.t) < at - gap) ?? null) : (sorted.find((m) => BigInt(m.t) > at + gap) ?? null)
}
