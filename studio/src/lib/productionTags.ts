import type { Stream } from '../model'

/** A replay of streams named one by one has at most this many cameras (the backend's limit). */
export const MAX_NAMED_STREAMS = 14

/**
 * Whether the streams are known never to have footage together: a stream that has ended did so before another one started.
 * A stream still being written proves nothing, since it has no end yet and its start can be ahead of this browser's clock for a few
 * seconds, so streams that are all live are never ruled out here; the backend checks the real footage when the replay starts.
 */
export function neverTogether(streams: Stream[]): boolean {
  const ends = streams.flatMap((s) => (s.endedAt === null ? [] : [s.endedAt]))
  if (streams.length < 2 || ends.length === 0) return false
  return Math.min(...ends) <= Math.max(...streams.map((s) => s.startedAt))
}

/** `12 min 30 s`, `45 s`, `2 h 5 min`. */
export function formatSpan(ms: number): string {
  const total = Math.round(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  if (h > 0) return `${h} h ${m} min`
  if (m > 0) return sec > 0 ? `${m} min ${sec} s` : `${m} min`
  return `${sec} s`
}
