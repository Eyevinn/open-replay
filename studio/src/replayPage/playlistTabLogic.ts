// The Playlist tab (#10 part A): the rules that need no React.
import type { Clip, Playlist } from '../model'
import { mmss } from './quickLogic'

/** The default name for a new playlist: `Playlist <n>`, the lowest n >= 1 that no playlist of the replay already has (exact match). */
export function nextPlaylistName(taken: readonly string[]): string {
  const used = new Set(taken)
  let n = 1
  while (used.has(`Playlist ${n}`)) n++
  return `Playlist ${n}`
}

const plural = (n: number) => `${n} clip${n === 1 ? '' : 's'}`
export { plural as clips }

/** The entry's clip, or undefined while the clip is not loaded. */
export const clipOf = (clips: readonly Clip[], clipId: string): Clip | undefined => clips.find((c) => c.id === clipId)

/** The speed a clip or entry plays at: the entry's own, else its clip's, else 100 % (ADR-0015). */
export const effectiveSpeed = (item: { speed?: number } | undefined, clip: { speed?: number } | undefined): number => {
  const s = item?.speed ?? clip?.speed ?? 1
  return s > 0 ? s : 1
}

type Entry = Pick<Playlist['items'][number], 'audio' | 'audioChannels'>

/** Whether the entry is silent as it stands: an empty list, or (no list) an old `audio: false` (ADR-0022). */
export const playsNone = (item: Entry): boolean => (item.audioChannels ? item.audioChannels.length === 0 : item.audio === false)

/** The channels an entry plays, out of the camera's `all`: its list, else none for an old `audio: false`, else all (ADR-0022). Indices the camera does not have are not listed. */
export const channelsPlayed = (item: Entry, all: readonly number[]): number[] =>
  item.audioChannels ? item.audioChannels.filter((c) => all.includes(c)) : item.audio === false ? [] : [...all]

/** One entry's length in ms of wall clock: the clip's length at the effective speed (`entry.speed ?? clip.speed`). An unknown clip counts 0. */
export const entryMs = (item: Pick<Playlist['items'][number], 'clipId' | 'speed'>, clips: readonly Clip[]): number => {
  const clip = clipOf(clips, item.clipId)
  return Math.round((clip?.durationMs ?? 0) / effectiveSpeed(item, clip))
}

/** Whether a run plays the entry: a skipped entry has `enabled: false`; absent means on (ADR-0016). */
export const isOn = (item: { enabled?: boolean }): boolean => item.enabled !== false

/** The first entry at or after `from` that a run plays, or null. */
export function enabledFrom(items: readonly { enabled?: boolean }[], from: number): number | null {
  for (let i = Math.max(0, from); i < items.length; i++) if (isOn(items[i]!)) return i
  return null
}

/** The sum of the entries' lengths at their speeds, in ms; skipped entries leave out. An entry whose clip is unknown counts 0. */
export function totalMs(playlist: Pick<Playlist, 'items'>, clips: readonly Clip[]): number {
  return playlist.items.reduce((sum, i) => sum + (isOn(i) ? entryMs(i, clips) : 0), 0)
}

/** The chip's tooltip: `<name> · <n> clips · <mm:ss>`. */
export const chipTitle = (p: Playlist, clips: readonly Clip[]): string => `${p.name} · ${plural(p.items.length)} · ${mmss(totalMs(p, clips))}`

/** ↑ (-1) or ↓ (+1) on the Next pointer: wraps at the ends; none (after the last) counts as one past the end. Empty list: stays. */
export function stepNext(next: number | null, by: -1 | 1, length: number, items?: readonly { enabled?: boolean }[]): number | null {
  if (length === 0) return null
  const one = (n: number | null): number => {
    const at = n ?? length
    if (by === -1) return at === 0 ? length - 1 : at - 1
    return at + 1 >= length ? 0 : at + 1
  }
  if (!items) return one(next)
  // Skipped entries are passed over; with every entry skipped Next stays where it is.
  let n = next
  for (let k = 0; k < length; k++) {
    n = one(n)
    if (isOn(items[n]!)) return n
  }
  return next
}

/** Where the Next pointer is after the entry at `from` was moved to final position `to`: it follows its entry. */
export function nextAfterMove(next: number | null, from: number, to: number, length: number): number | null {
  if (next === null) return null
  const order = Array.from({ length }, (_, i) => i)
  const [x] = order.splice(from, 1)
  order.splice(to, 0, x!)
  return order.indexOf(next)
}

/** Where Next is after the entry at `index` was taken out: the entry after it when Next was that one (none if it was last). */
export function nextAfterRemove(next: number | null, index: number, newLength: number): number | null {
  if (next === null) return null
  const n = next > index ? next - 1 : next
  return n < newLength ? n : null
}

/**
 * Next after the clips of the open playlist changed from outside the tab (the Last clip card or the + box took clips out,
 * or a read of the library). `prev` and `cur` are the entries' clip ids. A removal keeps Next on its entry, or on the one
 * after it when that was taken out; anything else (an add at the end, a reload) leaves it alone, clamped.
 */
export function reconcileNext(prev: readonly string[], cur: readonly string[], next: number | null): number | null {
  if (next === null) return null
  if (cur.length >= prev.length) return next < cur.length ? next : null
  let j = 0
  const kept = prev.map((id) => (j < cur.length && id === cur[j] ? j++ : null))
  if (j !== cur.length) return next < cur.length ? next : null // not a removal: keep the position
  const before = kept.slice(0, next).filter((k) => k !== null).length
  return before < cur.length ? before : null
}

// ---- Part B: a playlist run, as the backend's runner reports it ----

/** How often the tab asks the backend how the run is going, ms. The runner moves on at clip speed: seconds, not frames. */
export const RUN_POLL_MS = 1000

/**
 * The entry of the open playlist that plays now. The run reports the playing entry's `entryId` (ADR-0016), so the row is found by it wherever
 * a reorder put it. A backend that reports no `entryId` at all is read by its `index` in the list as it is now.
 */
export function playingIndex(items: readonly { entryId?: string }[], run: { entryId?: string | null; index?: number | null }): number | null {
  if (run.entryId === undefined) {
    const i = run.index
    return i === null || i === undefined || i < 0 || i >= items.length ? null : i
  }
  if (run.entryId === null) return null
  const at = items.findIndex((i) => i.entryId === run.entryId)
  return at >= 0 ? at : null
}

/** What the run has done with the rows above the playing one: it played them, or passed them (skipped, or moved there without playing). */
export type PassMark = 'played' | 'passed'

/** The mark of the row at `index`: only rows above the playing one (`now`) have one. `seen` holds the `entryId`s that were the playing entry in this pass. */
export function passMark(item: { entryId?: string }, index: number, now: number | null, seen: ReadonlySet<string>): PassMark | null {
  if (now === null || index >= now) return null
  return item.entryId !== undefined && seen.has(item.entryId) ? 'played' : 'passed'
}

/**
 * Played: the whole entries before the one playing (`durations`, at their speeds) plus how far into the playing one the
 * playhead is (`elapsed`, ms; none when the run has no playhead yet). Not Total minus the playlist's remaining time: the
 * runner adds the hold after the last Out to that. The caller clamps it to Total.
 */
export function playedMs(durations: readonly number[], now: number | null, finished: boolean, elapsed?: number | null): number {
  if (finished) return durations.reduce((a, b) => a + b, 0)
  if (now === null) return 0
  return durations.slice(0, now).reduce((a, b) => a + b, 0) + Math.max(0, elapsed ?? 0)
}

/**
 * The times footer's progress line (#131): one segment per entry a run plays (a zero length, a skipped entry, drops out),
 * `ms` its length and `fill` how much of it is played, 0..1: whole entries before the playing one 1, the playing one a
 * fraction, the rest 0. Derived from the same `played` the Played number shows.
 */
export function segmentFills(durations: readonly number[], played: number): { ms: number; fill: number }[] {
  const out: { ms: number; fill: number }[] = []
  let before = 0
  for (const ms of durations) {
    if (ms > 0) out.push({ ms, fill: Math.min(1, Math.max(0, (played - before) / ms)) })
    before += ms
  }
  return out
}

const COMPACT_KEY = 'open-replay.replay.playlistCompact'

/** Whether the Playlist tab shows one line per entry (#281), kept apart from the Clips tab's choice; the expanded entries when nothing is kept or storage cannot be read. */
export function loadPlaylistCompact(): boolean {
  try {
    return localStorage.getItem(COMPACT_KEY) === '1'
  } catch {
    return false
  }
}
export function savePlaylistCompact(on: boolean): void {
  try {
    localStorage.setItem(COMPACT_KEY, on ? '1' : '0')
  } catch {
    // private mode or full storage: the choice is just not kept
  }
}
