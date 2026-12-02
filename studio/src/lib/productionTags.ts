import type { Stream } from '../model'

/** A replay of streams named one by one has at most this many cameras (the backend's limit). */
export const MAX_NAMED_STREAMS = 14

/** How long all of the streams have footage for together, in ms: from the latest start to the earliest end, a stream still being written counting up to `now`. 0 when they do not overlap. */
export function overlapMs(streams: Stream[], now: number): number {
  if (streams.length === 0) return 0
  const start = Math.max(...streams.map((s) => s.startedAt))
  const end = Math.min(...streams.map((s) => s.endedAt ?? now))
  return Math.max(0, end - start)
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
