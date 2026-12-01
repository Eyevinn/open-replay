import type { Stream } from '../model'

/** The two tags that name the production a stream was recorded for: Open Live's capture writes the first, older recordings the second. */
export const PRODUCTION_KEYS = ['openlive-production', 'production'] as const

export interface ProductionOption {
  /** `key=value`, for example `openlive-production=prod-1`. */
  tag: string
  /** Streams carrying it, the program flow of a capture not counted. */
  cameras: number
  /** The production's name, for an Open Live capture, whose flow labels are `<production name> – <source name>`. */
  name: string | null
}

/** The part of an Open Live flow label before its first ` – `, or null for any other label. */
const nameOfLabel = (label: string) => {
  const at = label.indexOf(' – ')
  return at > 0 ? label.slice(0, at) : null
}

/** The productions the store holds, one per distinct production tag. */
export function productionOptions(streams: Stream[]): ProductionOption[] {
  const found = new Map<string, number>()
  const names = new Map<string, Map<string, number>>()
  for (const s of streams) {
    for (const key of PRODUCTION_KEYS) {
      const value = s.tags[key]
      if (!value) continue
      const tag = `${key}=${value}`
      found.set(tag, (found.get(tag) ?? 0) + (s.tags['openlive-role'] === 'pgm' ? 0 : 1))
      const name = key === 'openlive-production' ? nameOfLabel(s.label) : null
      if (name) names.set(tag, names.get(tag)?.set(name, (names.get(tag)?.get(name) ?? 0) + 1) ?? new Map([[name, 1]]))
    }
  }
  // The most common name among a production's flow labels.
  const nameOf = (tag: string) => [...(names.get(tag) ?? [])].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  return [...found].map(([tag, cameras]) => ({ tag, cameras, name: nameOf(tag) })).sort((a, b) => (a.name ?? a.tag).localeCompare(b.name ?? b.tag) || a.tag.localeCompare(b.tag))
}

/** The tags a replay of a production selects: an Open Live capture needs the role as well, so the program is left out (ADR-0008). */
export const replayTagsFor = (productionTag: string): string[] => (productionTag.startsWith('openlive-production=') ? [productionTag, 'openlive-role=iso'] : [productionTag])

/** Tags handed from the Streams page to New replay, read once. */
let prefill: string[] | null = null
export const setReplayPrefill = (tags: string[]) => {
  prefill = tags
}
export const takeReplayPrefill = (): string[] | null => {
  const t = prefill
  prefill = null
  return t
}

/** Streams handed over by id, read once. */
let prefillIds: string[] | null = null
export const setReplayFlowIds = (ids: string[]) => {
  prefillIds = ids
}
export const takeReplayFlowIds = (): string[] | null => {
  const t = prefillIds
  prefillIds = null
  return t
}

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
