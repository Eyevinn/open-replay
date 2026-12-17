// Quick replay / clip (#8 part A): the rules that need no React. Times are nanosecond strings on the group's axis.
import type { Clip } from '../model'
import type { Ns, ReplayView } from '../lib/replayV3/types'
import { addMs, diffMs } from '../lib/replayV3/ns'

/** The length buttons until Settings saves a list of its own. */
export const LENGTHS: readonly number[] = [5, 10, 15, 30]
export const DEFAULT_LENGTH_S = 10
export const MIN_LENGTHS = 1
export const MAX_LENGTHS = 6
export const MIN_LENGTH_S = 1
export const MAX_LENGTH_S = 120
const LENGTH_KEY = 'open-replay.replay.quickLengthS'

export type LengthsCheck = { ok: true; lengths: number[] } | { ok: false; error: string }

/** The rules for the length buttons: 1 to 6 of them, each a whole 1 to 120 s, no duplicates; the result is ascending. */
export function checkLengths(texts: readonly string[]): LengthsCheck {
  if (texts.length < MIN_LENGTHS || texts.length > MAX_LENGTHS) return { ok: false, error: `Use 1 to ${MAX_LENGTHS} lengths.` }
  const nums: number[] = []
  for (const t of texts) {
    const x = t.trim()
    const n = /^\d+$/.test(x) ? Number(x) : NaN
    if (!Number.isInteger(n) || n < MIN_LENGTH_S || n > MAX_LENGTH_S) return { ok: false, error: `Each length is a whole number of seconds, ${MIN_LENGTH_S} to ${MAX_LENGTH_S}.` }
    nums.push(n)
  }
  if (new Set(nums).size !== nums.length) return { ok: false, error: 'Each length can only be used once.' }
  return { ok: true, lengths: nums.sort((x, y) => x - y) }
}

/** The length to start with: the last picked if it is a button, else 10 s if that is one, else the second button (the only one when there is one). */
export function startLength(picked: number | null, lengths: readonly number[]): number {
  if (picked !== null && lengths.includes(picked)) return picked
  if (lengths.includes(DEFAULT_LENGTH_S)) return DEFAULT_LENGTH_S
  return lengths[1] ?? lengths[0] ?? DEFAULT_LENGTH_S
}

/** The saved length when it is one of the buttons; otherwise {@link startLength}'s choice. */
export function loadLength(lengths: readonly number[] = LENGTHS): number {
  try {
    const raw = localStorage.getItem(LENGTH_KEY)
    return startLength(raw === null ? null : Number(raw), lengths)
  } catch {
    return startLength(null, lengths)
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
