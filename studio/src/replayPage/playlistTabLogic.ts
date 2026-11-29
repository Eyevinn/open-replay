// The Playlist tab (#10 part A): the rules that need no React.
import type { Clip, Playlist } from '../model'
import { mmss } from './quickLogic'

export const NEW_PLAYLIST = 'New playlist'

const plural = (n: number) => `${n} clip${n === 1 ? '' : 's'}`
export { plural as clips }

/** The entry's clip, or undefined while the clip is not loaded. */
export const clipOf = (clips: readonly Clip[], clipId: string): Clip | undefined => clips.find((c) => c.id === clipId)

/** The sum of the entries' lengths, in ms. An entry whose clip is unknown counts 0. */
export function totalMs(playlist: Pick<Playlist, 'items'>, clips: readonly Clip[]): number {
  return playlist.items.reduce((sum, i) => sum + (clipOf(clips, i.clipId)?.durationMs ?? 0), 0)
}

/** The chip's tooltip: `<name> · <n> clips · <mm:ss>`. */
export const chipTitle = (p: Playlist, clips: readonly Clip[]): string => `${p.name} · ${plural(p.items.length)} · ${mmss(totalMs(p, clips))}`

/** ↑ (-1) or ↓ (+1) on the Next pointer: wraps at the ends; none (after the last) counts as one past the end. Empty list: stays. */
export function stepNext(next: number | null, by: -1 | 1, length: number): number | null {
  if (length === 0) return null
  const at = next ?? length
  if (by === -1) return at === 0 ? length - 1 : at - 1
  return at + 1 >= length ? 0 : at + 1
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
