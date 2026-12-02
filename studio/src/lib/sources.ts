import type { ReplaySet, Stream } from '../model'
import { displayName, frameRate, groupStreams, isProgram } from './sourceGroups'

/** One camera of a replay, as the Replays page shows it. */
export interface Source {
  /** The camera key: the `angle` tag, else `openlive-source`, else the flow id (as the API's `keyOf`). */
  key: string
  flowId: string
  name: string
  /** `live`: still being written. `no-signal`: recorded, no longer written. `missing`: a named stream the store does not list. */
  state: 'live' | 'no-signal' | 'missing'
  /** `50 fps`, or empty when unknown or not live. */
  rate: string
  /** A live source whose frame rate differs from the most common one among this replay's live sources. */
  odd: boolean
}

const keyOf = (s: Stream): string => s.tags.angle || s.tags['openlive-source'] || s.id

/** True when the stream carries every `key=value` tag. */
const hasTags = (s: Stream, tags: string[]): boolean =>
  tags.every((t) => {
    const at = t.indexOf('=')
    return at > 0 && s.tags[t.slice(0, at)] === t.slice(at + 1)
  })

/**
 * The sources of a replay, worked out from the streams the store lists (no API call). Named streams: those ids in the replay's
 * order, an id the store lacks is `missing`. Tags: every stream with all the tags, program flows left out, in the order of `groupStreams`.
 */
export function sourcesOf(set: Pick<ReplaySet, 'selector' | 'cameras'>, streams: Stream[]): Source[] {
  const groups = groupStreams(streams)
  const groupOf = new Map(groups.flatMap((g) => g.streams.map((s) => [s.id, g] as const)))
  const nameOf = (s: Stream, key: string) => set.cameras[key]?.label || displayName(s, groupOf.get(s.id))

  let found: Source[]
  if (set.selector.kind === 'endpoints') {
    const byId = new Map(streams.map((s) => [s.id, s]))
    found = set.selector.flowIds.map((id) => {
      const s = byId.get(id)
      if (!s) return { key: id, flowId: id, name: set.cameras[id]?.label || id.slice(0, 8), state: 'missing', rate: '', odd: false }
      const key = keyOf(s)
      return { key, flowId: id, name: nameOf(s, key), state: s.endedAt === null ? 'live' : 'no-signal', rate: s.endedAt === null ? frameRate(s) : '', odd: false }
    })
  } else {
    const tags = set.selector.tags
    found = groups
      .flatMap((g) => g.streams)
      .filter((s) => !isProgram(s) && hasTags(s, tags))
      .map((s) => {
        const key = keyOf(s)
        return { key, flowId: s.id, name: nameOf(s, key), state: s.endedAt === null ? 'live' : 'no-signal', rate: s.endedAt === null ? frameRate(s) : '', odd: false } as Source
      })
  }

  // The most common frame rate among the live sources; a tie goes to the one seen first.
  const counts = new Map<string, number>()
  for (const s of found) if (s.rate) counts.set(s.rate, (counts.get(s.rate) ?? 0) + 1)
  let common = ''
  let best = 0
  for (const [rate, n] of counts) if (n > best) [common, best] = [rate, n]
  return found.map((s) => ({ ...s, odd: s.rate !== '' && s.rate !== common }))
}
