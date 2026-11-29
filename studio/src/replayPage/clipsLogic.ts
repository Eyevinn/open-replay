// Mark In, Mark Out and the clip bars (#7 part B): the rules that need no React. Times are nanosecond strings on
// the group's axis, compared with BigInt, never as JSON numbers.
import type { Ns } from '../lib/replayV3/types'

/** What Mark In and Mark Out remember: the pending In, and an Out set without an In before it. */
export interface Marking {
  inT: Ns | null
  /** Wall-clock time of the In (epoch ms), for display. */
  inAt: number
  outT: Ns | null
}
export const NO_MARKING: Marking = { inT: null, inAt: 0, outT: null }

const gt = (a: Ns, b: Ns) => BigInt(a) > BigInt(b)

/** Mark In at `t`: In moves there, and an Out at or before the new In is dropped. */
export function withIn(m: Marking, t: Ns, at: number): Marking {
  return { inT: t, inAt: at, outT: m.outT !== null && !gt(m.outT, t) ? null : m.outT }
}

/** Mark Out at `t`: a clip when an In is set and `t` is after it; otherwise the point is remembered as Out. */
export function markOutAt(m: Marking, t: Ns): { save: { inT: Ns; inAt: number; outT: Ns } } | { marking: Marking } {
  if (m.inT !== null && gt(t, m.inT)) return { save: { inT: m.inT, inAt: m.inAt, outT: t } }
  return { marking: { ...m, outT: t } }
}

/** The Out flag shows only once an In is set before it. */
export const shownOut = (m: Marking): Ns | null => (m.inT !== null && m.outT !== null && gt(m.outT, m.inT) ? m.outT : null)

/** `calc(<end %> - <start %>)` with three decimals, as the mockup sets a bar's width. */
export const spanWidth = (a: number, b: number): string => `calc(${b.toFixed(3)}% - ${a.toFixed(3)}%)`

/** HH:MM:SS:FF of `ms` after a start whose UTC text is `startUtc`, on a grid of `frameMs`. */
export function frameClock(startUtc: string | null | undefined, ms: number, frameMs: number): string {
  const base = startUtc ? Date.parse(startUtc) : NaN
  if (Number.isNaN(base)) return '--:--:--:--'
  const d = new Date(base + Math.floor(ms))
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}:${p(Math.floor(d.getUTCMilliseconds() / frameMs))}`
}
