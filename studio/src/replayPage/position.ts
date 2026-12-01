import { diffMs } from '../lib/replayV3/ns'
import type { Instant, ReplayView } from '../lib/replayV3/types'

/** The live margin when the backend has not reported one (Strom's default, 1500 ms). */
export const DEFAULT_LIVE_MARGIN_MS = 1500

export interface Position {
  /** Start of the recording (0 on the bar), or null until the range is known. */
  start: Instant | null
  /** True when the start and the live edge are both known. */
  known: boolean
  /** The live point in ms from the start: the live edge minus the live margin. */
  liveMs: number
  /** The playhead in ms from the start (the live point while there is no cursor). */
  cursorMs: number
  marginMs: number
}

/** The live point and the playhead in ms from the start of the recording; shared by the timeline and the transport. */
export function positionOf(view: ReplayView): Position {
  const start = view.range.start
  const edge = view.range.liveEdge ?? view.range.liveEdgeEstimate
  const marginMs = view.liveMargin.ms ?? DEFAULT_LIVE_MARGIN_MS
  const known = start !== null && edge !== null
  const liveMs = known ? Math.max(0, diffMs(edge.t, start.t) - marginMs) : 0
  const cursor = view.motion.cursor
  const cursorMs = known && cursor ? diffMs(cursor.at.t, start.t) : liveMs
  return { start, known, liveMs, cursorMs, marginMs }
}

let scrubbing = false
/** The timeline sets this while a drag is in progress, so the transport does not send seeks that fight it. */
export const setScrubbing = (on: boolean): void => {
  scrubbing = on
}
export const isScrubbing = (): boolean => scrubbing
