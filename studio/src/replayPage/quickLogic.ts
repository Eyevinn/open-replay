// Quick replay / clip (#8 part A): the rules that need no React. Times are nanosecond strings on the group's axis.
import type { Clip } from '../model'
import type { Ns, ReplayView } from '../lib/replayV3/types'
import { addMs, diffMs } from '../lib/replayV3/ns'

export const LENGTHS = [5, 10, 15, 30] as const
export const DEFAULT_LENGTH_S = 10
const LENGTH_KEY = 'open-replay.replay.quickLengthS'

/** The saved length (5, 10, 15 or 30 s); 10 when nothing valid is kept. */
export function loadLength(): number {
  try {
    const n = Number(localStorage.getItem(LENGTH_KEY))
    return (LENGTHS as readonly number[]).includes(n) ? n : DEFAULT_LENGTH_S
  } catch {
    return DEFAULT_LENGTH_S
  }
}
export function saveLength(s: number): void {
  try {
    localStorage.setItem(LENGTH_KEY, String(s))
  } catch {
    // private mode or full storage: the length is just not kept
  }
}

/** Replay's speed: 50 % when the fader is at 100 %, otherwise the fader's speed (0 % included). */
export const replaySpeed = (fader: number): number => (fader === 1 ? 0.5 : fader)

/** The clip's range for a length: ending at the live edge. */
export function rangeFromLive(liveEdge: Ns, lengthS: number): { inT: Ns; outT: Ns } {
  return { inT: addMs(liveEdge, -lengthS * 1000), outT: liveEdge }
}

/** The clip with the highest number (a clip the server has not numbered yet counts as the newest). */
export function newestClip(clips: Clip[]): Clip | null {
  let best: Clip | null = null
  for (const c of clips) if (best === null || c.number === 0 || (best.number !== 0 && c.number > best.number)) best = c
  return best
}

/** The clip the card shows: the picked one if it still exists, else the newest. */
export function cardClip(clips: Clip[], pickedId: string | null): Clip | null {
  return clips.find((c) => c.id === pickedId) ?? newestClip(clips)
}

/** `mm:ss`, `hh:mm:ss` past an hour. */
export function mmss(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const p = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  return h > 0 ? `${p(h)}:${p(m)}:${p(total % 60)}` : `${p(m)}:${p(total % 60)}`
}

/** The clip is cued: Strom holds its range, nothing plays and the playhead is still on In (within 0.05 s). */
export function isCued(view: ReplayView, clip: Clip): boolean {
  const { cue, speed, cursor } = view.motion
  if (!cue || cue.in.t !== clip.inT) return false
  if (speed !== null && speed !== 0) return false
  return cursor !== null && Math.abs(diffMs(cursor.at.t, clip.inT)) <= 50
}
