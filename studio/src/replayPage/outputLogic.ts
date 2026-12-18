import type { ReplayView } from '../lib/replayV3/types'
import type { Clip, EndAction } from '../model'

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

/** What a screen holds: its player's state and the clip the Studio put on it (null when none). */
export interface ScreenClip {
  view: ReplayView
  open: Clip | null
}

/** A cue is held at the clip's In: paused, with the playhead within 0.05 s of In. */
function isCued(view: ReplayView, open: Clip | null): boolean {
  const { cue, speed, cursor } = view.motion
  if (!open || !cue || speed !== 0) return false
  try {
    return BigInt(cue.in.t) === BigInt(open.inT) && (!cursor || abs(BigInt(cursor.at.t) - BigInt(cue.in.t)) <= CUE_SLACK_NS)
  } catch {
    return false
  }
}

/**
 * What the Cued and Playing clip cells say, from Strom's state and the Studio's own. The panel reports the program (on-air) role.
 * - Playing clip: PGM only. The clip PGM holds when it is not cued, or the entry a run on PGM is playing. A dash when PGM is live.
 *   A clip or a run playing on PRV is not on air, so it shows here as a dash.
 * - Cued: PGM's cue at In (amber), else PRV's cue at In (amber), else the entry after the one a run is playing (normal colour, whichever
 *   screen the run is on), else a dash.
 * `pgm` and `prv` are the roles as they are now, so after a Take the cells follow them. `run.onAir` is false for a run on PRV (default true).
 */
export function outputState(
  view: ReplayView,
  open: Clip | null,
  run: { now: string | null; next: string | null; onAir?: boolean },
  prv: ScreenClip | null = null,
): OutputState {
  const dash = '–'
  const pgmCued = isCued(view, open)
  const prvCued = prv !== null && isCued(prv.view, prv.open)
  const onAir = run.onAir !== false
  const cued = pgmCued && open ? { text: open.name, amber: true } : prvCued && prv?.open ? { text: prv.open.name, amber: true } : { text: run.next ?? dash, amber: false }
  return {
    cued,
    playing: view.motion.live === true ? dash : open && !pgmCued ? open.name : onAir ? (run.now ?? dash) : dash,
  }
}

const abs = (n: bigint) => (n < 0n ? -n : n)

/** The three end actions and their labels, shared by the Clips tab, the Playlist tab and the Output panel. */
export const END_OPTIONS: [EndAction, string][] = [
  ['freeze', 'Hold last frame'],
  ['live', 'Back to live'],
  ['loop', 'Loop'],
]

/** The label of an end action. */
export const endLabel = (a: EndAction): string => END_OPTIONS.find(([v]) => v === a)?.[1] ?? ''
