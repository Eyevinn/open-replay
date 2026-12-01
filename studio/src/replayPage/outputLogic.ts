import type { ReplayView } from '../lib/replayV3/types'
import type { Clip } from '../model'

// The Output panel (#11): Seconds after is kept in whole frames at the group's frame rate, and the panel is worked out
// from Strom's state, not from event names.

const SEC_NS = 1_000_000_000n
/** The longest Seconds after, seconds. */
export const MAX_SECONDS_AFTER = 10

/** One frame in ns. Until the group's grid is known a "frame" counts as one second, so the default is still one second (not 25 frames of an unknown rate). */
export const frameNsOf = (outputFrameNs: number | null | undefined): bigint => (outputFrameNs && outputFrameNs > 0 ? BigInt(Math.round(outputFrameNs)) : SEC_NS)

/** The most frames that stay within `MAX_SECONDS_AFTER`. */
export const maxFrames = (fns: bigint): number => Number((BigInt(MAX_SECONDS_AFTER) * SEC_NS) / fns)

/** One second, as whole frames at this rate. */
export const defaultFrames = (fns: bigint): number => Number((SEC_NS + fns / 2n) / fns)

/** Seconds typed into the field, as whole frames: rounded, between 0 and 10 s. Null for something that is not a number. */
export function framesFromSeconds(seconds: number, fns: bigint): number | null {
  if (!Number.isFinite(seconds)) return null
  const clamped = Math.min(MAX_SECONDS_AFTER, Math.max(0, seconds))
  return Math.min(maxFrames(fns), Math.round((clamped * 1e9) / Number(fns)))
}

/** Frames as the field shows them: seconds with at most one decimal ("1", "0.4"). */
export function secondsShown(frames: number, fns: bigint): string {
  const s = Math.round((Number(BigInt(frames) * fns) / 1e9) * 10) / 10
  return String(s)
}

/** Frames as a length in ns (exact, BigInt). */
export const framesNs = (frames: number, fns: bigint): bigint => BigInt(frames) * fns

/** Frames as the `secondsAfter` the backend takes: frames x frameNs / 1e9. */
export const framesSeconds = (frames: number, fns: bigint): number => Number(framesNs(frames, fns)) / 1e9

/** Out plus the seconds after, as a nanosecond string. */
export const outAfter = (outT: string, frames: number, fns: bigint): string => (BigInt(outT) + framesNs(frames, fns)).toString()

/** The cue is dropped when the playhead is further than this from In (ns). */
const CUE_SLACK_NS = 50_000_000n

export interface OutputState {
  cued: { text: string; amber: boolean }
  playing: string
}

/**
 * What the Cued and Playing clip cells say, from Strom's state and the Studio's own: the open clip, and while a run goes the
 * entry playing and the one after it.
 * - Cued: the open clip when Strom holds a cue at its In, paused and with the playhead within 0.05 s of In (amber). Else the next
 *   entry of a running playlist (normal colour). Else a dash.
 * - Playing clip: the open clip when it is not cued, or the entry the run is playing. A dash when live.
 */
export function outputState(view: ReplayView, open: Clip | null, run: { now: string | null; next: string | null }): OutputState {
  const { cue, speed, live, cursor } = view.motion
  let cued = false
  if (open && cue && speed === 0) {
    try {
      cued = BigInt(cue.in.t) === BigInt(open.inT) && (!cursor || abs(BigInt(cursor.at.t) - BigInt(cue.in.t)) <= CUE_SLACK_NS)
    } catch {
      cued = false
    }
  }
  const dash = '–'
  return {
    cued: cued && open ? { text: open.name, amber: true } : { text: run.next ?? dash, amber: false },
    playing: live === true ? dash : open && !cued ? open.name : (run.now ?? dash),
  }
}

const abs = (n: bigint) => (n < 0n ? -n : n)
